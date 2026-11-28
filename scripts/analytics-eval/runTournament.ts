import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runPositionDebiasedPairwiseJudge } from "./pairwiseJudge.js";
import { shutdownAgyAcpDaemon } from "../../server/agyAcpClient.js";

const WORKTREE_ROOT = process.cwd();
const INPUTS_DIR = path.resolve(WORKTREE_ROOT, "tmp/analytics-eval/datasets/inputs");
const TRUTH_DIR = path.resolve(WORKTREE_ROOT, "tmp/analytics-eval/datasets/truth");
const OUT_DIR = path.resolve(WORKTREE_ROOT, "tmp/analytics-eval/results/tournament-neon");

const CONTENDERS = {
  "arch-a-v2": path.resolve(WORKTREE_ROOT, "experiments/arch-a-graph/outputs/v2"),
  "arch-b-v2.1": path.resolve(WORKTREE_ROOT, "experiments/arch-b-hypo/runs/v2.1-deepseek-full"),
  "arch-c-v2": path.resolve(WORKTREE_ROOT, "experiments/arch-c-contrast/outputs/full_ds_v2")
} as const;

type ContenderKey = keyof typeof CONTENDERS;

const MATCHUPS: ReadonlyArray<[ContenderKey, ContenderKey]> = [
  ["arch-a-v2", "arch-b-v2.1"],
  ["arch-a-v2", "arch-c-v2"],
  ["arch-b-v2.1", "arch-c-v2"]
];

const TOURNAMENT_SLICES = [
  "bench-large-mu-x",
  "bench-large-conveyor",
  "bench-small-spring-hooke",
  "slice-eval-s04"
] as const;

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const tasks: Array<{ left: ContenderKey; right: ContenderKey; sliceId: string }> = [];
  for (const sliceId of TOURNAMENT_SLICES) {
    for (const [left, right] of MATCHUPS) {
      tasks.push({ left, right, sliceId });
    }
  }

  const results: Array<{
    sliceId: string;
    left: ContenderKey;
    right: ContenderKey;
    winner: string;
    forwardWinner: string;
    reversedWinner: string;
    verdictSummary: string;
    raw: unknown;
  }> = [];

  const wins: Record<ContenderKey, number> = { "arch-a-v2": 0, "arch-b-v2.1": 0, "arch-c-v2": 0 };
  const ties: Record<ContenderKey, number> = { "arch-a-v2": 0, "arch-b-v2.1": 0, "arch-c-v2": 0 };

  // Run 2 matchups in parallel (= 4 concurrent forward/reversed calls)
  for (let i = 0; i < tasks.length; i += 2) {
    const batch = tasks.slice(i, i + 2);
    const out = await Promise.all(
      batch.map(async ({ left, right, sliceId }) => {
        console.log(`[tournament] ${sliceId}: ${left} vs ${right} (forward + reversed)...`);
        const res = await runPositionDebiasedPairwiseJudge({
          leftPath: path.join(CONTENDERS[left], `${sliceId}.submission.json`),
          rightPath: path.join(CONTENDERS[right], `${sliceId}.submission.json`),
          slicePath: path.join(INPUTS_DIR, `${sliceId}.json`),
          truthPath: path.join(TRUTH_DIR, `${sliceId}.truth.json`)
        });
        const winnerName = res.consensusWinner === "LEFT"
          ? left
          : res.consensusWinner === "RIGHT"
            ? right
            : res.consensusWinner;
        console.log(
          `  -> ${sliceId} | ${left} vs ${right}: WINNER=${winnerName} (fwd=${res.forward.winner}, rev=${res.reversed.winner})`
        );
        return {
          sliceId,
          left,
          right,
          winner: winnerName,
          forwardWinner: res.forward.winner,
          reversedWinner: res.reversed.winner,
          verdictSummary: res.forward.verdictSummary,
          raw: res
        };
      })
    );
    for (const r of out) {
      results.push(r);
      if (r.winner === r.left) wins[r.left] += 1;
      else if (r.winner === r.right) wins[r.right] += 1;
      else {
        ties[r.left] += 1;
        ties[r.right] += 1;
      }
    }
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    judgeModel: process.env.EVAL_JUDGE_MODEL || "gemini-4-neon-high",
    slices: TOURNAMENT_SLICES,
    standings: (Object.keys(CONTENDERS) as ContenderKey[]).map((k) => ({
      contender: k,
      wins: wins[k],
      ties: ties[k],
      losses: TOURNAMENT_SLICES.length * 2 - wins[k] - ties[k]
    })).sort((a, b) => b.wins - a.wins || b.ties - a.ties),
    matches: results.map(({ raw: _raw, ...rest }) => rest),
    fullMatches: results
  };

  await writeFile(path.join(OUT_DIR, "tournament-summary.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log("\n=== TOURNAMENT STANDINGS ===");
  console.log(JSON.stringify(summary.standings, null, 2));
}

main()
  .then(() => {
    shutdownAgyAcpDaemon();
    process.exit(0);
  })
  .catch((err) => {
    console.error("[runTournament] Failed:", err);
    shutdownAgyAcpDaemon();
    process.exit(1);
  });
