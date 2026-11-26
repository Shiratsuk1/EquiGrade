import type {
  AblationSampleRecord,
  AblationSuiteEvaluation,
  AcademicComparisonResult,
  BootstrapInterval,
  PresetMetricsSummary,
  WilcoxonSignedRankResult
} from "./ablationMetrics.js";
import { ABLATION_PRESETS, type NextGenAblationPresetId } from "./ablationPresets.js";

export interface ReportMetadata {
  model: string;
  arbiterModel: string;
  reasoningEffort: string;
  datasetSource: string;
  sampleCount: number;
  mode: "live" | "dry-run";
  cachePath?: string;
  resumedRecordCount?: number;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeCsvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function fmtNum(val: number | null | undefined, digits = 3): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "N/A";
  return val.toFixed(digits);
}

function fmtPct(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "N/A";
  return `${val.toFixed(digits)}%`;
}

function fmtCi(ci: BootstrapInterval, digits = 3, suffix = ""): string {
  if (ci.estimate === null || !Number.isFinite(ci.estimate)) return "N/A";
  const est = `${ci.estimate.toFixed(digits)}${suffix}`;
  if (ci.ciLow === null || ci.ciHigh === null || !Number.isFinite(ci.ciLow) || !Number.isFinite(ci.ciHigh)) {
    return est;
  }
  return `${est} [${ci.ciLow.toFixed(digits)}${suffix}, ${ci.ciHigh.toFixed(digits)}${suffix}]`;
}

function fmtSigned(val: number | null | undefined, digits = 3, suffix = ""): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "N/A";
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(digits)}${suffix}`;
}

function fmtPValue(w: WilcoxonSignedRankResult): string {
  if (w.method === "degenerate") return "1.0000 (ns)";
  const pText = w.pValue < 0.0001 ? "< 0.0001" : w.pValue.toFixed(4);
  return `${pText} (${w.stars})`;
}

function fmtComparisonCompact(comp: AcademicComparisonResult, digits = 3, suffix = ""): string {
  if (comp.grade === "unavailable") return "N/A";
  return `${fmtSigned(comp.absoluteDelta, digits, suffix)} (${fmtSigned(comp.rawRelativeChangePct, 1, "%")} · ${comp.zhLabel})`;
}

/**
 * Render publication-grade Markdown ablation report following strict academic significance tiers:
 *   < 3.0% 微小差异 / 基本相当; 3.0%~9.9% 小幅领先; 10.0%~24.9% 明显提升; >= 25.0% 大幅提升 / 显著跨档.
 */
export function renderAblationMarkdownReport(
  evaluation: AblationSuiteEvaluation,
  metadata: ReportMetadata
): string {
  const currencySymbol = evaluation.pricing.currency === "USD" ? "$" : "¥";
  const lines: string[] = [];

  lines.push("# 衡准（EquiGrade）论文 6 组受控消融实验与心理测量统计报告");
  lines.push("");
  if (metadata.mode === "dry-run") {
    lines.push("> [!NOTE]");
    lines.push("> 本报告由 `--dry-run` 离线确定性合成夹具生成，用于验证 6 组消融统计管线、Bootstrap 95% CI、Wilcoxon 检验与风险–覆盖率曲线链路，**未发起任何真实外部模型 API 调用**。");
    lines.push("");
  }

  lines.push("## 1. 实验协议与可复现配置");
  lines.push("");
  lines.push(`- **生成时间**：\`${evaluation.generatedAt}\``);
  lines.push(`- **运行模式**：\`${metadata.mode}\``);
  lines.push(`- **数据集来源**：\`${metadata.datasetSource}\`（共 \`${metadata.sampleCount}\` 份样本）`);
  lines.push(`- **主视觉/评判模型**：\`${metadata.model}\`（\`reasoning=${metadata.reasoningEffort}\`）`);
  lines.push(`- **Stage 3 冲突仲裁模型**：\`${metadata.arbiterModel}\``);
  lines.push(`- **采样温度硬锁定**：\`temperature = ${evaluation.temperature}\``);
  lines.push(`- **确定性随机种子**：\`seed = ${evaluation.seed}\``);
  lines.push(`- **Bootstrap 重采样**：\`B = ${evaluation.bootstrapIterations}\` 次，置信水平 \`${(evaluation.confidenceLevel * 100).toFixed(0)}%\``);
  lines.push(
    `- **费用核算费率（${evaluation.pricing.currency} / 1M Tokens）**：主模型 输入 \`${evaluation.pricing.inputPricePerMillion}\` / 输出 \`${evaluation.pricing.outputPricePerMillion}\`；仲裁模型 输入 \`${evaluation.pricing.arbiterInputPricePerMillion ?? evaluation.pricing.inputPricePerMillion}\` / 输出 \`${evaluation.pricing.arbiterOutputPricePerMillion ?? evaluation.pricing.outputPricePerMillion}\``
  );
  if (metadata.cachePath) {
    lines.push(`- **断点续跑 JSONL 缓存**：\`${metadata.cachePath}\`（命中缓存 \`${metadata.resumedRecordCount ?? 0}\` 条）`);
  }
  lines.push("");

  lines.push("## 2. 6 组受控消融主结果对照表（点估计与 1,000× Bootstrap 95% CI）");
  lines.push("");
  lines.push("| 实验组 | QWK (95% CI) | MAE (95% CI) | Pearson r (95% CI) | PDE% (95% CI) | Washout FPR% (95% CI) | Stage 3 触发率 | 平均单卷 Token | 估算单卷费用 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const s of evaluation.presets) {
    const def = ABLATION_PRESETS[s.preset];
    const bold = s.preset === evaluation.referencePreset ? "**" : "";
    lines.push(
      `| ${bold}${def.paperLabel}${bold} | ${fmtCi(s.qwk, 3)} | ${fmtCi(s.mae, 3)} | ${fmtCi(s.pearsonR, 3)} | ${fmtCi(s.pdePct, 1, "%")} | ${fmtCi(s.washoutFprPct, 1, "%")} | ${fmtPct(s.stage3TriggerRatePct, 1)} | ${Math.round(s.avgTotalTokens)} | ${currencySymbol}${s.estimatedCostPerPaper.toFixed(4)} |`
    );
  }
  lines.push("");

  lines.push(`## 3. 相对完整系统（\`${evaluation.referencePreset}\`）配对统计显著性与学术分级`);
  lines.push("");
  lines.push("> 学术差异显著性分级标准：相对变化 `< 3.0%` 记为「微小差异 / 基本相当」；`3.0% ~ 9.9%` 记为「小幅领先 / 轻微优势」；`10.0% ~ 24.9%` 记为「明显提升 / 较显著差异」；`>= 25.0%` 记为「大幅提升 / 显著跨档」。Wilcoxon 检验基于同一样本集上的逐卷绝对误差配对差值 $|e_{\\text{baseline}}| - |e_{\\text{target}}|$ 计算双尾 $p$ 值。");
  lines.push("");
  lines.push("| 对照基线 → 完整系统 | 配对样本数 | QWK 绝对差 Δ / 相对变化 / 分级 | MAE 绝对差 Δ / 相对变化 / 分级 | PDE% 变化与分级 | Washout FPR% 变化与分级 | Wilcoxon W / 双尾 p |");
  lines.push("|---|---:|---|---|---|---|---:|");
  for (const cmp of evaluation.pairwiseComparisons) {
    const baseDef = ABLATION_PRESETS[cmp.baselinePreset];
    lines.push(
      `| ${baseDef.shortLabel} → **${cmp.targetPreset}** | ${cmp.pairedSampleCount} | ${fmtComparisonCompact(cmp.qwk, 3)} | ${fmtComparisonCompact(cmp.mae, 3)} | ${fmtComparisonCompact(cmp.pdePct, 1, "pp")} | ${fmtComparisonCompact(cmp.washoutFprPct, 1, "pp")} | W=${cmp.absErrorWilcoxon.statisticW.toFixed(1)}, p=${fmtPValue(cmp.absErrorWilcoxon)} |`
    );
  }
  lines.push("");

  lines.push("### 3.1 配对 Bootstrap 95% CI（目标组 − 基线组）");
  lines.push("");
  lines.push("| 对照基线 | ΔQWK (95% CI) | ΔMAE (95% CI) | ΔPearson r (95% CI) | ΔPDE (pp, 95% CI) | ΔWashout FPR (pp, 95% CI) |");
  lines.push("|---|---:|---:|---:|---:|---:|");
  for (const cmp of evaluation.pairwiseComparisons) {
    lines.push(
      `| ${ABLATION_PRESETS[cmp.baselinePreset].shortLabel} | ${fmtCi(cmp.qwk.pairedDeltaCi, 3)} | ${fmtCi(cmp.mae.pairedDeltaCi, 3)} | ${fmtCi(cmp.pearsonR.pairedDeltaCi, 3)} | ${fmtCi(cmp.pdePct.pairedDeltaCi, 1)} | ${fmtCi(cmp.washoutFprPct.pairedDeltaCi, 1)} |`
    );
  }
  lines.push("");

  lines.push("## 4. Risk–Coverage Curve（风险–覆盖率曲线：复核高风险队列后的残余错误率衰减）");
  lines.push("");
  const firstCurve = evaluation.presets[0]?.riskCoverage;
  const rateHeaders = (firstCurve?.points ?? []).map(
    (pt) => `复核 ${Math.round(pt.reviewRate * 100)}% (覆盖 ${Math.round(pt.coverage * 100)}%)`
  );
  lines.push(`| 实验组 | AURC | ${rateHeaders.join(" | ")} |`);
  lines.push(`|---|---:|${rateHeaders.map(() => "---:").join("|")}|`);
  for (const s of evaluation.presets) {
    const cells = s.riskCoverage.points.map(
      (pt) => `${fmtPct(pt.residualErrorRate * 100, 1)} (MAE ${pt.residualMae.toFixed(2)})`
    );
    lines.push(`| ${ABLATION_PRESETS[s.preset].shortLabel} | ${s.riskCoverage.aurc.toFixed(4)} | ${cells.join(" | ")} |`);
  }
  lines.push("");

  lines.push("## 5. 单卷算力与经济性明细");
  lines.push("");
  lines.push("| 实验组 | 平均模型调用数 | 平均耗时 (s) | Prompt Tokens | Completion Tokens | Reasoning Tokens | 需复核率 | 估算单卷费用 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const s of evaluation.presets) {
    lines.push(
      `| ${ABLATION_PRESETS[s.preset].shortLabel} | ${s.avgModelCalls.toFixed(2)} | ${(s.avgDurationMs / 1000).toFixed(2)} | ${Math.round(s.avgPromptTokens)} | ${Math.round(s.avgCompletionTokens)} | ${Math.round(s.avgReasoningTokens)} | ${fmtPct(s.needsReviewRatePct, 1)} | ${currencySymbol}${s.estimatedCostPerPaper.toFixed(4)} |`
    );
  }
  lines.push("");

  lines.push("## 6. 消融实验组定义与架构对照");
  lines.push("");
  lines.push("| 代号 | 架构配置 | 核心检验目的 |");
  lines.push("|---|---|---|");
  for (const s of evaluation.presets) {
    const def = ABLATION_PRESETS[s.preset];
    lines.push(`| \`${def.paperLabel}\` | ${def.architectureSummary} | ${def.researchPurpose} |`);
  }
  lines.push("");

  return lines.join("\n");
}

/**
 * Render per-sample, per-preset detailed CSV table (RFC 4180 compliant).
 */
export function renderAblationDetailsCsv(
  recordsByPreset: ReadonlyMap<NextGenAblationPresetId, readonly AblationSampleRecord[]>,
  evaluation: AblationSuiteEvaluation
): string {
  const headers = [
    "preset",
    "sample_id",
    "sample_index",
    "category",
    "question_type",
    "max_score",
    "ground_truth_score",
    "predicted_score",
    "abs_error",
    "status",
    "risk_score",
    "has_alteration",
    "stage3_triggered",
    "arbiter_subquestion_count",
    "subquestion_count",
    "pde_numerator",
    "pde_denominator",
    "washout_fp_numerator",
    "washout_fp_denominator",
    "model_call_count",
    "duration_ms",
    "prompt_tokens",
    "completion_tokens",
    "reasoning_tokens",
    "total_tokens",
    "estimated_cost",
    "currency"
  ];

  const rows: string[] = [headers.join(",")];
  for (const presetSummary of evaluation.presets) {
    const records = recordsByPreset.get(presetSummary.preset) ?? [];
    for (const r of records) {
      const pdeDenom = r.subquestions.filter(
        (sq) => sq.groundTruthStatus !== "correct" || sq.groundTruthScore < sq.maxScore - 1e-6
      ).length;
      const pdeNum = r.subquestions.filter(
        (sq) =>
          (sq.groundTruthStatus !== "correct" || sq.groundTruthScore < sq.maxScore - 1e-6)
          && (sq.priorHallucinated === true || sq.predictedStatus === "correct" || sq.predictedScore >= sq.maxScore - 1e-6)
      ).length;
      const washDenom = r.subquestions.filter(
        (sq) => sq.hasAlteration && (sq.groundTruthStatus !== "correct" || sq.groundTruthScore < sq.maxScore - 1e-6)
      ).length;
      const washNum = r.subquestions.filter(
        (sq) =>
          sq.hasAlteration
          && (sq.groundTruthStatus !== "correct" || sq.groundTruthScore < sq.maxScore - 1e-6)
          && (sq.washoutFalsePositive === true || sq.predictedStatus === "correct" || sq.predictedScore > sq.groundTruthScore + 1e-6)
      ).length;

      const pricing = evaluation.pricing;
      const arbiterIn = Math.min(r.tokens.promptTokens, r.tokens.arbiterPromptTokens ?? 0);
      const arbiterOut = Math.min(r.tokens.completionTokens, r.tokens.arbiterCompletionTokens ?? 0);
      const baseIn = Math.max(0, r.tokens.promptTokens - arbiterIn);
      const baseOut = Math.max(0, r.tokens.completionTokens - arbiterOut);
      const cost =
        (baseIn / 1_000_000) * pricing.inputPricePerMillion
        + (baseOut / 1_000_000) * pricing.outputPricePerMillion
        + (arbiterIn / 1_000_000) * (pricing.arbiterInputPricePerMillion ?? pricing.inputPricePerMillion)
        + (arbiterOut / 1_000_000) * (pricing.arbiterOutputPricePerMillion ?? pricing.outputPricePerMillion);

      rows.push(
        [
          r.preset,
          r.sampleId,
          r.sampleIndex,
          r.category ?? "",
          r.questionType ?? "small",
          r.maxScore,
          r.groundTruthScore,
          r.predictedScore,
          Math.abs(r.predictedScore - r.groundTruthScore).toFixed(4),
          r.status,
          r.riskScore.toFixed(4),
          Boolean(r.hasAlteration),
          r.stage3Triggered,
          r.arbiterSubquestionCount,
          r.subquestionCount,
          pdeNum,
          pdeDenom,
          washNum,
          washDenom,
          r.modelCallCount,
          Math.round(r.durationMs),
          r.tokens.promptTokens,
          r.tokens.completionTokens,
          r.tokens.reasoningTokens,
          r.tokens.totalTokens,
          cost.toFixed(6),
          pricing.currency
        ]
          .map(escapeCsvCell)
          .join(",")
      );
    }
  }
  return rows.join("\n") + "\n";
}

/**
 * Render self-contained publication-grade SVG Risk–Coverage Curve (no external assets/fonts required).
 */
export function renderRiskCoverageSvg(
  evaluation: AblationSuiteEvaluation,
  options: { width?: number; height?: number; title?: string } = {}
): string {
  const width = options.width ?? 920;
  const height = options.height ?? 500;
  const margin = { top: 56, right: 245, bottom: 68, left: 74 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;

  const allPoints = evaluation.presets.flatMap((p) => p.riskCoverage.points);
  const maxReviewRate = Math.max(0.3, ...allPoints.map((pt) => pt.reviewRate));
  const rawMaxErrPct = Math.max(10, ...allPoints.map((pt) => pt.residualErrorRate * 100));
  const yMaxPct = Math.min(100, Math.ceil(rawMaxErrPct / 10) * 10);

  const xScale = (reviewRate: number) => margin.left + (reviewRate / maxReviewRate) * plotW;
  const yScale = (errPct: number) => margin.top + plotH - (errPct / yMaxPct) * plotH;

  const xTicks = [0, 0.05, 0.1, 0.15, 0.2, 0.3].filter((v) => v <= maxReviewRate + 1e-6);
  const yTickCount = 5;
  const yTicks = Array.from({ length: yTickCount + 1 }, (_, i) => (yMaxPct * i) / yTickCount);

  const svgParts: string[] = [];
  svgParts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="EquiGrade Risk-Coverage Curve">`
  );
  svgParts.push(`<style>
    .bg { fill: #ffffff; }
    .title { font: 700 17px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; fill: #0f172a; }
    .subtitle { font: 400 12px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; fill: #475569; }
    .axis-label { font: 600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; fill: #1e293b; }
    .tick { font: 400 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #475569; }
    .grid { stroke: #e2e8f0; stroke-width: 1; }
    .axis { stroke: #334155; stroke-width: 1.5; }
    .legend-title { font: 700 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #0f172a; }
    .legend-text { font: 500 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #1e293b; }
    .legend-sub { font: 400 10.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #64748b; }
  </style>`);

  svgParts.push(`<rect class="bg" x="0" y="0" width="${width}" height="${height}" rx="8"/>`);

  const title = options.title ?? "Risk–Coverage Curve: Residual Error Decay under High-Risk Human Review";
  svgParts.push(`<text class="title" x="${margin.left}" y="26">${escapeHtml(title)}</text>`);
  svgParts.push(
    `<text class="subtitle" x="${margin.left}" y="44">EquiGrade Controlled Ablation (T=${evaluation.temperature}, Seed=${evaluation.seed}, B=${evaluation.bootstrapIterations} Bootstrap)</text>`
  );

  // Grid lines and Y-axis ticks
  for (const yVal of yTicks) {
    const y = yScale(yVal);
    svgParts.push(`<line class="grid" x1="${margin.left}" y1="${y.toFixed(1)}" x2="${(margin.left + plotW).toFixed(1)}" y2="${y.toFixed(1)}"/>`);
    svgParts.push(`<text class="tick" x="${margin.left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end">${yVal.toFixed(0)}%</text>`);
  }

  // X-axis ticks (review rate + coverage)
  for (const xVal of xTicks) {
    const x = xScale(xVal);
    svgParts.push(`<line class="grid" x1="${x.toFixed(1)}" y1="${margin.top}" x2="${x.toFixed(1)}" y2="${(margin.top + plotH).toFixed(1)}"/>`);
    svgParts.push(`<text class="tick" x="${x.toFixed(1)}" y="${(margin.top + plotH + 18).toFixed(1)}" text-anchor="middle">${Math.round(xVal * 100)}%</text>`);
    svgParts.push(`<text class="tick" x="${x.toFixed(1)}" y="${(margin.top + plotH + 33).toFixed(1)}" text-anchor="middle">(${Math.round((1 - xVal) * 100)}%)</text>`);
  }

  // Axes
  svgParts.push(`<line class="axis" x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${margin.top + plotH}"/>`);
  svgParts.push(`<line class="axis" x1="${margin.left}" y1="${margin.top + plotH}" x2="${margin.left + plotW}" y2="${margin.top + plotH}"/>`);

  // Axis labels
  svgParts.push(
    `<text class="axis-label" x="${(margin.left + plotW / 2).toFixed(1)}" y="${height - 14}" text-anchor="middle">Human Review Rate % (Auto Coverage %)</text>`
  );
  svgParts.push(
    `<text class="axis-label" transform="translate(22, ${(margin.top + plotH / 2).toFixed(1)}) rotate(-90)" text-anchor="middle">Batch Residual Error Rate (%)</text>`
  );

  // Plot curves
  for (const summary of evaluation.presets) {
    const def = ABLATION_PRESETS[summary.preset];
    const pts = summary.riskCoverage.points;
    if (pts.length === 0) continue;
    const pathD = pts
      .map((pt, i) => `${i === 0 ? "M" : "L"}${xScale(pt.reviewRate).toFixed(1)},${yScale(pt.residualErrorRate * 100).toFixed(1)}`)
      .join(" ");
    const strokeWidth = summary.preset === evaluation.referencePreset ? 3.2 : 2.1;
    const dashAttr = def.chartDash ? ` stroke-dasharray="${def.chartDash}"` : "";
    svgParts.push(`<path d="${pathD}" fill="none" stroke="${def.chartColor}" stroke-width="${strokeWidth}"${dashAttr}/>`);

    for (const pt of pts) {
      const cx = xScale(pt.reviewRate).toFixed(1);
      const cy = yScale(pt.residualErrorRate * 100).toFixed(1);
      const r = summary.preset === evaluation.referencePreset ? 4.2 : 3.2;
      svgParts.push(
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${def.chartColor}" stroke="#ffffff" stroke-width="1.2"><title>${escapeHtml(def.paperLabel)} | Review ${Math.round(pt.reviewRate * 100)}%: Residual Error ${(pt.residualErrorRate * 100).toFixed(1)}%, MAE ${pt.residualMae.toFixed(2)}</title></circle>`
      );
    }
  }

  // Legend card
  const legendX = margin.left + plotW + 18;
  const legendY = margin.top + 4;
  const legendH = 38 + evaluation.presets.length * 42;
  svgParts.push(
    `<rect x="${legendX}" y="${legendY}" width="214" height="${legendH}" rx="6" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>`
  );
  svgParts.push(`<text class="legend-title" x="${legendX + 12}" y="${legendY + 22}">Ablation Groups (AURC)</text>`);

  evaluation.presets.forEach((summary, idx) => {
    const def = ABLATION_PRESETS[summary.preset];
    const rowY = legendY + 42 + idx * 42;
    const dashAttr = def.chartDash ? ` stroke-dasharray="${def.chartDash}"` : "";
    const strokeWidth = summary.preset === evaluation.referencePreset ? 3.2 : 2.2;
    svgParts.push(
      `<line x1="${legendX + 12}" y1="${rowY}" x2="${legendX + 38}" y2="${rowY}" stroke="${def.chartColor}" stroke-width="${strokeWidth}"${dashAttr}/>`
    );
    svgParts.push(`<circle cx="${legendX + 25}" cy="${rowY}" r="3.2" fill="${def.chartColor}"/>`);
    svgParts.push(`<text class="legend-text" x="${legendX + 46}" y="${rowY + 4}">${escapeHtml(def.shortLabel)}</text>`);
    svgParts.push(
      `<text class="legend-sub" x="${legendX + 46}" y="${rowY + 19}">AURC ${summary.riskCoverage.aurc.toFixed(3)} · QWK ${fmtNum(summary.qwk.estimate, 3)}</text>`
    );
  });

  svgParts.push("</svg>");
  return svgParts.join("\n");
}

/**
 * Render self-contained HTML artifact embedding the SVG Risk–Coverage curve and statistical tables.
 */
export function renderRiskCoverageHtml(
  evaluation: AblationSuiteEvaluation,
  metadata: ReportMetadata
): string {
  const svg = renderRiskCoverageSvg(evaluation);
  const currencySymbol = evaluation.pricing.currency === "USD" ? "$" : "¥";

  const mainRows = evaluation.presets
    .map((s) => {
      const def = ABLATION_PRESETS[s.preset];
      const highlight = s.preset === evaluation.referencePreset ? ' class="ref-row"' : "";
      return `<tr${highlight}>
        <td>${escapeHtml(def.paperLabel)}</td>
        <td>${escapeHtml(fmtCi(s.qwk, 3))}</td>
        <td>${escapeHtml(fmtCi(s.mae, 3))}</td>
        <td>${escapeHtml(fmtCi(s.pearsonR, 3))}</td>
        <td>${escapeHtml(fmtCi(s.pdePct, 1, "%"))}</td>
        <td>${escapeHtml(fmtCi(s.washoutFprPct, 1, "%"))}</td>
        <td>${escapeHtml(fmtPct(s.stage3TriggerRatePct, 1))}</td>
        <td>${Math.round(s.avgTotalTokens)}</td>
        <td>${currencySymbol}${s.estimatedCostPerPaper.toFixed(4)}</td>
      </tr>`;
    })
    .join("\n");

  const pairRows = evaluation.pairwiseComparisons
    .map((cmp) => {
      return `<tr>
        <td>${escapeHtml(ABLATION_PRESETS[cmp.baselinePreset].shortLabel)} → ${escapeHtml(cmp.targetPreset)}</td>
        <td>${escapeHtml(fmtComparisonCompact(cmp.qwk, 3))}</td>
        <td>${escapeHtml(fmtComparisonCompact(cmp.mae, 3))}</td>
        <td>${escapeHtml(fmtComparisonCompact(cmp.pdePct, 1, "pp"))}</td>
        <td>${escapeHtml(fmtComparisonCompact(cmp.washoutFprPct, 1, "pp"))}</td>
        <td>W=${cmp.absErrorWilcoxon.statisticW.toFixed(1)}, p=${escapeHtml(fmtPValue(cmp.absErrorWilcoxon))}</td>
      </tr>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>EquiGrade 6-Group Ablation &amp; Risk-Coverage Report</title>
  <style>
    :root { color-scheme: light; }
    body { margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.5; }
    .container { max-width: 1120px; margin: 0 auto; }
    h1 { font-size: 22px; margin: 0 0 8px; }
    h2 { font-size: 16px; margin: 24px 0 10px; color: #1e293b; }
    .meta { display: flex; flex-wrap: wrap; gap: 12px 20px; font-size: 12.5px; color: #475569; margin-bottom: 18px; }
    .badge { background: #e2e8f0; color: #0f172a; padding: 2px 8px; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px; margin-bottom: 18px; overflow-x: auto; }
    svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th, td { padding: 8px 10px; border-bottom: 1px solid #e2e8f0; text-align: right; white-space: nowrap; }
    th:first-child, td:first-child { text-align: left; }
    th { background: #f1f5f9; font-weight: 600; color: #334155; }
    tr.ref-row td { background: #eff6ff; font-weight: 600; }
    .footnote { font-size: 12px; color: #64748b; margin-top: 10px; }
  </style>
</head>
<body>
  <div class="container">
    <h1>衡准（EquiGrade）论文 6 组消融实验与风险–覆盖率分析</h1>
    <div class="meta">
      <span>模式: <span class="badge">${escapeHtml(metadata.mode)}</span></span>
      <span>模型: <span class="badge">${escapeHtml(metadata.model)}</span></span>
      <span>仲裁: <span class="badge">${escapeHtml(metadata.arbiterModel)}</span></span>
      <span>样本数: <span class="badge">N=${metadata.sampleCount}</span></span>
      <span>温度: <span class="badge">T=${evaluation.temperature}</span></span>
      <span>种子: <span class="badge">seed=${evaluation.seed}</span></span>
      <span>Bootstrap: <span class="badge">B=${evaluation.bootstrapIterations}</span></span>
    </div>

    <div class="card">
      <h2>Risk–Coverage Curve（高风险样本人工复核残余错误率衰减）</h2>
      ${svg}
    </div>

    <div class="card">
      <h2>6 组受控消融心理测量与经济性主表（95% Bootstrap CI）</h2>
      <table>
        <thead>
          <tr>
            <th>实验组</th>
            <th>QWK (95% CI)</th>
            <th>MAE (95% CI)</th>
            <th>Pearson r (95% CI)</th>
            <th>PDE% (95% CI)</th>
            <th>Washout FPR% (95% CI)</th>
            <th>Stage 3 触发率</th>
            <th>均单卷 Token</th>
            <th>估算单卷费用</th>
          </tr>
        </thead>
        <tbody>
          ${mainRows}
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>配对统计显著性检验（Wilcoxon Signed-Rank Test &amp; 学术差异分级）</h2>
      <table>
        <thead>
          <tr>
            <th>对照组 → 完整系统</th>
            <th>QWK 变化</th>
            <th>MAE 变化</th>
            <th>PDE% 变化</th>
            <th>Washout FPR% 变化</th>
            <th>配对绝对误差 Wilcoxon</th>
          </tr>
        </thead>
        <tbody>
          ${pairRows}
        </tbody>
      </table>
      <p class="footnote">差异分级标准：&lt; 3.0% 微小差异/基本相当；3.0%–9.9% 小幅领先；10.0%–24.9% 明显提升；≥ 25.0% 大幅提升/显著跨档。</p>
    </div>
  </div>
</body>
</html>
`;
}
