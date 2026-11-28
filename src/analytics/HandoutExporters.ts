import { renderFormulaResult } from "../../shared/formulaNormalizer";
import type {
  ClusterPedagogicalReview,
  CohortAnalyticsL1Report,
  CohortAnalyticsL2Briefing,
  ProcessPedagogicalReview,
  SubquestionPedagogicalInsight
} from "../../shared/types";
import {
  formatStepBadge,
  formatSubquestionHeading,
  humanizeAnalyticsSchemaLeaks,
  splitChalkboardLines,
  tokenizePedagogicalProse
} from "./PedagogicalMathProse";

function pct(rate: number | null | undefined, digits = 1): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "--";
  return `${(rate * 100).toFixed(digits)}%`;
}

function normalizeMatchExpr(expr: string): string {
  return expr.normalize("NFKC").replace(/[\s$]/g, "").toLowerCase();
}

export function findClusterReview(
  insight: SubquestionPedagogicalInsight | undefined,
  rank1Based: number,
  displayExpression: string
): ClusterPedagogicalReview | undefined {
  if (!insight?.clusterReviews?.length) return undefined;
  const byRank = insight.clusterReviews.find((r) => r.clusterRank === rank1Based);
  if (byRank) return byRank;
  const target = normalizeMatchExpr(displayExpression);
  return insight.clusterReviews.find((r) => normalizeMatchExpr(r.observedExpression) === target);
}

export function findProcessReview(
  insight: SubquestionPedagogicalInsight | undefined,
  rank1Based: number,
  quoteLatex: string
): ProcessPedagogicalReview | undefined {
  if (!insight?.processReviews?.length) return undefined;
  const byRank = insight.processReviews.find((r) => r.processRank === rank1Based);
  if (byRank) return byRank;
  const target = normalizeMatchExpr(quoteLatex);
  return insight.processReviews.find((r) => normalizeMatchExpr(r.quoteLatex) === target);
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderTextWithMathMlForPrint(
  raw: string,
  options?: { preferFormulaWhenPure?: boolean }
): string {
  const tokens = tokenizePedagogicalProse(raw, options);
  return tokens
    .map((tok) => {
      if (tok.type === "newline") return "<br/>";
      if (tok.type === "code") return `<code>${escapeHtml(tok.value)}</code>`;
      if (tok.type === "math-pending") return `<span>${escapeHtml(tok.raw)}</span>`;
      if (tok.type === "math") {
        const res = renderFormulaResult(tok.value, {
          displayMode: tok.display,
          output: "mathml"
        });
        if (res.html) return res.html;
        return `<span class="formula-fallback">${escapeHtml(res.fallbackText)}</span>`;
      }
      return escapeHtml(tok.value);
    })
    .join("");
}

function renderBoardContrastForPrint(raw: string): string {
  const lines = splitChalkboardLines(raw);
  return lines
    .map((line) => renderTextWithMathMlForPrint(line, { preferFormulaWhenPure: true }))
    .join("<br/>");
}

export function buildPrintableHtmlHandout(params: {
  l1: CohortAnalyticsL1Report;
  l2: CohortAnalyticsL2Briefing | null;
  mode: "student_worksheet" | "teacher_guide";
}): string {
  const { l1, l2, mode } = params;
  const isStudent = mode === "student_worksheet";
  const docTitle = isStudent
    ? `${l1.templateTitle} · 靶向纠错 5 分钟当堂微练单`
    : `${l1.templateTitle} · 批后学情诊断与试卷讲评教案`;

  const styles = `
    @page { size: A4; margin: 14mm 16mm; }
    * { box-sizing: border-box; }
    body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", serif; color: #0f172a; line-height: 1.65; margin: 0; padding: 24px 32px; max-width: 920px; margin-inline: auto; }
    header.sheet-head { border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 18px; }
    h1 { font-size: 20px; margin: 0 0 6px; }
    .meta-bar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; font-size: 13px; color: #334155; }
    h2 { font-size: 16px; margin: 20px 0 10px; padding-left: 9px; border-left: 4px solid #2563eb; }
    h3 { font-size: 14px; margin: 14px 0 6px; }
    table { width: 100%; border-collapse: collapse; margin: 10px 0 14px; font-size: 12.5px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 9px; text-align: left; vertical-align: top; }
    th { background: #f1f5f9; font-weight: 700; }
    .callout { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px 14px; margin: 10px 0; font-size: 13px; }
    .exercise-box { border: 1px solid #94a3b8; border-radius: 8px; padding: 14px 16px; margin-bottom: 18px; break-inside: avoid; }
    .exercise-tag { font-size: 12px; color: #b45309; font-weight: 700; margin-bottom: 6px; }
    .problem-body { font-size: 14.5px; line-height: 1.8; margin: 8px 0; }
    .work-space { height: 155px; border-top: 1px dashed #cbd5e1; margin-top: 12px; padding-top: 6px; color: #94a3b8; font-size: 11px; }
    .solution-box { background: #f0fdf4; border: 1px solid #86efac; border-radius: 6px; padding: 10px 12px; margin-top: 10px; font-size: 13px; }
    .print-toolbar { display: flex; gap: 10px; justify-content: flex-end; margin-bottom: 16px; padding: 10px 14px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; }
    .print-toolbar button { padding: 6px 14px; border-radius: 6px; border: 1px solid #2563eb; background: #2563eb; color: #fff; font-weight: 600; cursor: pointer; }
    @media print { .print-toolbar { display: none; } body { padding: 0; } }
  `;

  if (isStudent) {
    const exercises = l2?.variantExercises ?? [];
    const weaknessTitles = l2?.commonWeaknesses.length
      ? l2.commonWeaknesses.slice(0, 2).map((w) => w.specificWeaknessTitle).join("；")
      : l1.lossAttribution.slice(0, 2).map((x) => x.label).join("；");
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(docTitle)}</title><style>${styles}</style></head><body>
      <div class="print-toolbar"><button onclick="window.print()">立即打印 / 另存为 PDF（A4）</button></div>
      <header class="sheet-head">
        <h1>${escapeHtml(l1.templateTitle)} · 课后靶向纠错微练单</h1>
        <div class="meta-bar">
          <span>班级：_____________ &nbsp;&nbsp; 姓名：_____________ &nbsp;&nbsp; 建议限时：5–8 分钟</span>
          <span>针对薄弱环节：${renderTextWithMathMlForPrint(weaknessTitles || l1.primaryBottleneckSummary)}</span>
        </div>
      </header>
      <div class="callout"><strong>作答规范提示：</strong>请严格核对①物理过程正负号与矢量方向；②实验仪器最小分度下一位估读尾零与国际单位制换算；③多选题逐项核实物理前提判据。</div>
      ${exercises.map((ex, i) => `
        <section class="exercise-box">
          <div class="exercise-tag">【靶向变式 ${i + 1}】${renderTextWithMathMlForPrint(ex.title)}（针对薄弱点：${renderTextWithMathMlForPrint(ex.targetedWeakness)}）</div>
          <div class="problem-body">${renderTextWithMathMlForPrint(ex.problemStatementLatex)}</div>
          <div class="work-space">作答与关键物理方程书写区：</div>
        </section>
      `).join("")}
    </body></html>`;
  }

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(docTitle)}</title><style>${styles}</style></head><body>
    <div class="print-toolbar"><button onclick="window.print()">打印教师讲评备课详案 / 另存为 PDF</button></div>
    <header class="sheet-head">
      <h1>${escapeHtml(l1.templateTitle)} — 批后学情诊断与讲评备课详案</h1>
      <div class="meta-bar">
        <span>有效样本：${l1.sampleCount} 份 · 均分：${l1.meanScore} / ${l1.totalScore} 分（得分率 ${pct(l1.difficultyIndex)}）</span>
        <span>中位数：${l1.medianScore} · 标准差：${l1.stdDev} · ${l1.discriminationIndex !== null ? `区分度 D = ${l1.discriminationIndex.toFixed(2)}` : ""}</span>
      </div>
    </header>
    <div class="callout"><strong>核心讲评锚点：</strong>${renderTextWithMathMlForPrint(l1.primaryBottleneckSummary)}</div>
    ${l2 ? `
      <h2>一、 本题暴露的问题处理共性薄弱维</h2>
      <div class="callout">${renderTextWithMathMlForPrint(l2.executiveSummary)}</div>
      <table><thead><tr><th>共性能力维</th><th>本题具体薄弱环节</th><th>数据实证</th><th>课堂教学抓手</th></tr></thead><tbody>
        ${l2.commonWeaknesses.map((w) => `<tr><td>${escapeHtml(w.competencyLabel)}</td><td>${renderTextWithMathMlForPrint(w.specificWeaknessTitle)}</td><td>${renderTextWithMathMlForPrint(w.evidenceSummary)}</td><td>${renderTextWithMathMlForPrint(w.teachingPrescription)}</td></tr>`).join("")}
      </tbody></table>
      <h2>二、 逐小问考点逻辑、错因还原与思路引回</h2>
      ${l1.subquestions.map((sq, sqIdx) => {
        const ins = l2.subquestionInsights.find((s) => s.subquestionId === sq.subquestionId);
        const heading = formatSubquestionHeading(sq.title, sqIdx);
        const scopeNote = sq.evaluatedSampleCount < l1.sampleCount ? ` · 参评样本 ${sq.evaluatedSampleCount} 份` : "";
        return `
          <div class="callout">
            <h3>${escapeHtml(heading.badge)} ${renderTextWithMathMlForPrint(heading.displayTitle)}（均分 ${sq.meanScore}/${sq.maxScore} · 得分率 ${pct(sq.scoreRate)}${scopeNote}）</h3>
            ${ins ? `<p><strong>考点与选项/步骤逻辑：</strong>${renderTextWithMathMlForPrint(ins.questionEssenceAndOptionMap)}</p>` : ""}
            ${ins?.boardContrastLatex ? `<p><strong>黑板正误对照：</strong><br/>${renderBoardContrastForPrint(ins.boardContrastLatex)}</p>` : ""}
            ${sq.topWrongClusters.slice(0, 4).map((cl, idx) => {
              const cr = findClusterReview(ins, idx + 1, cl.displayExpression);
              return `<p>• <strong>典型错答 ${renderTextWithMathMlForPrint(cl.displayExpression, { preferFormulaWhenPure: true })}（${cl.count} 人）</strong>${cr ? `［${escapeHtml(humanizeAnalyticsSchemaLeaks(cr.shortErrorTag))}］— <em>错因</em>：${renderTextWithMathMlForPrint(cr.whyWrong)}；<em>引回思路</em>：${renderTextWithMathMlForPrint(cr.howToLeadBack)}` : ""}</p>`;
            }).join("")}
          </div>
        `;
      }).join("")}
      <h2>三、 分钟级讲评课时间轴</h2>
      <table><thead><tr><th>顺序</th><th>环节</th><th>时长</th><th>数据依据</th><th>板书与投屏动作</th></tr></thead><tbody>
        ${l2.lectureScript.map((s) => `<tr><td>${s.stepOrder}</td><td>${renderTextWithMathMlForPrint(s.segmentTitle)}</td><td>${s.suggestedMinutes} min</td><td>${renderTextWithMathMlForPrint(s.dataEvidence)}</td><td>${renderTextWithMathMlForPrint(s.boardAction)}</td></tr>`).join("")}
      </tbody></table>
      <h2>四、 靶向同构变式微练（含教师参考答案与解析）</h2>
      ${l2.variantExercises.map((ex, i) => `
        <section class="exercise-box">
          <div class="exercise-tag">【变式 ${i + 1}】${renderTextWithMathMlForPrint(ex.title)}（靶向：${renderTextWithMathMlForPrint(ex.targetedWeakness)}）</div>
          <div class="problem-body">${renderTextWithMathMlForPrint(ex.problemStatementLatex)}</div>
          <div class="solution-box">
            <div><strong>参考答案：</strong>${renderTextWithMathMlForPrint(ex.referenceAnswerLatex, { preferFormulaWhenPure: true })}</div>
            <div style="margin-top:6px;"><strong>关键解析：</strong>${renderTextWithMathMlForPrint(ex.keyAnalysisLatex)}</div>
          </div>
        </section>
      `).join("")}
    ` : `
      <h2>一、 批次失分环节分布</h2>
      <table><thead><tr><th>失分环节</th><th>人次</th><th>累计失分</th><th>占比</th><th>本题具体表现</th></tr></thead><tbody>
        ${l1.lossAttribution.map((r) => `<tr><td>${escapeHtml(r.label)}</td><td>${r.instanceCount}</td><td>${r.pointsLost}</td><td>${pct(r.shareOfTotalLostPoints)}</td><td>${renderTextWithMathMlForPrint(r.specificContextHint)}</td></tr>`).join("")}
      </tbody></table>
    `}
  </body></html>`;
}

function escapeMarkdownTableCell(raw: string): string {
  return raw
    .replace(/\r\n|\r|\n/g, "<br/>")
    .replace(/\|/g, "\\|")
    .trim();
}

export function buildMarkdownHandout(
  l1: CohortAnalyticsL1Report,
  l2: CohortAnalyticsL2Briefing | null
): string {
  const lines: string[] = [];
  lines.push(`# ${l1.templateTitle} — 批后学情诊断与试卷讲评备课讲义`);
  lines.push("");
  lines.push(`> 题型：${l1.questionType === "small" ? "物理小题" : "物理解答大题"} · 有效样本：${l1.sampleCount} 份 · 满分：${l1.totalScore} 分 · 均分：${l1.meanScore} 分（得分率 ${pct(l1.difficultyIndex)}）`);
  lines.push("");

  if (l2) {
    lines.push("## 一、 本题核心学情与共性问题处理薄弱点");
    lines.push("");
    lines.push(humanizeAnalyticsSchemaLeaks(l2.executiveSummary));
    lines.push("");
    lines.push("| 共性问题处理能力维 | 本题具体薄弱点 | 数据证据 | 课堂教学抓手 |");
    lines.push("|---|---|---|---|");
    for (const w of l2.commonWeaknesses) {
      lines.push(
        `| ${escapeMarkdownTableCell(w.competencyLabel)} | ${escapeMarkdownTableCell(humanizeAnalyticsSchemaLeaks(w.specificWeaknessTitle))} | ${escapeMarkdownTableCell(humanizeAnalyticsSchemaLeaks(w.evidenceSummary))} | ${escapeMarkdownTableCell(humanizeAnalyticsSchemaLeaks(w.teachingPrescription))} |`
      );
    }
    lines.push("");
  }

  lines.push("## 二、 逐小问考点拆解、高频错答剖析与思路引回");
  lines.push("");
  for (const [sqIdx, sq] of l1.subquestions.entries()) {
    const ins = l2?.subquestionInsights.find((s) => s.subquestionId === sq.subquestionId);
    const heading = formatSubquestionHeading(sq.title, sqIdx);
    const denom = sq.evaluatedSampleCount > 0 ? sq.evaluatedSampleCount : l1.sampleCount;
    const scopeNote = sq.evaluatedSampleCount < l1.sampleCount ? ` · 参评样本 ${sq.evaluatedSampleCount} 份` : "";
    lines.push(`### ${heading.badge} ${heading.displayTitle}（均分 ${sq.meanScore} / ${sq.maxScore} 分 · 得分率 ${pct(sq.scoreRate)}${scopeNote}）`);
    if (ins?.questionEssenceAndOptionMap) {
      lines.push(`- **考点与选项/步骤关联**：${humanizeAnalyticsSchemaLeaks(ins.questionEssenceAndOptionMap)}`);
    }
    if (l1.questionType === "large" && sq.points.length > 0) {
      lines.push("");
      lines.push("| 步骤 | 步骤内容 | 分值 | 做对人数与比例 | 未得分情况 |");
      lines.push("|---|---|---:|---|---|");
      for (const [ptIdx, pt] of sq.points.entries()) {
        lines.push(
          `| ${escapeMarkdownTableCell(formatStepBadge(pt.pointId, ptIdx))} | ${escapeMarkdownTableCell(pt.title)} | ${pt.maxScore} | ${pt.masteredCount}/${denom} (${pct(pt.masteryRate)}) | 写错 ${pt.wroteWrongCount} 人 · 未写出 ${pt.omittedCount} 人 |`
        );
      }
    }
    if (sq.topWrongClusters.length > 0) {
      lines.push("");
      for (const [idx, cl] of sq.topWrongClusters.slice(0, 4).entries()) {
        const cr = findClusterReview(ins, idx + 1, cl.displayExpression);
        lines.push(`- **高频错答 \`${cl.displayExpression}\`（${cl.count} 人，占错答 ${pct(cl.shareOfWrong)}）**${cr ? ` · 【${humanizeAnalyticsSchemaLeaks(cr.shortErrorTag)}】` : ""}`);
        if (cr) {
          lines.push(`  - 错因还原：${humanizeAnalyticsSchemaLeaks(cr.whyWrong)}`);
          lines.push(`  - 思路引回：${humanizeAnalyticsSchemaLeaks(cr.howToLeadBack)}`);
        }
      }
    }
    lines.push("");
  }

  if (l2) {
    lines.push("## 三、 讲评课分钟级时间分配脚本");
    lines.push("");
    lines.push("| 顺序 | 讲评环节 | 建议时长 | 数据依据 | 板书与投屏动作 |");
    lines.push("|---:|---|---:|---|---|");
    for (const step of l2.lectureScript) {
      lines.push(
        `| ${step.stepOrder} | ${escapeMarkdownTableCell(humanizeAnalyticsSchemaLeaks(step.segmentTitle))} | ${step.suggestedMinutes} 分钟 | ${escapeMarkdownTableCell(humanizeAnalyticsSchemaLeaks(step.dataEvidence))} | ${escapeMarkdownTableCell(humanizeAnalyticsSchemaLeaks(step.boardAction))} |`
      );
    }
    lines.push("");
    lines.push("## 四、 靶向同构变式微练");
    lines.push("");
    l2.variantExercises.forEach((ex, index) => {
      lines.push(`### 变式题 ${index + 1}：${humanizeAnalyticsSchemaLeaks(ex.title)}`);
      lines.push(`- **针对薄弱点**：${humanizeAnalyticsSchemaLeaks(ex.targetedWeakness)}`);
      lines.push(`- **题目**：\n${humanizeAnalyticsSchemaLeaks(ex.problemStatementLatex)}`);
      lines.push(`- **参考答案**：${humanizeAnalyticsSchemaLeaks(ex.referenceAnswerLatex)}`);
      lines.push(`- **关键解析**：${humanizeAnalyticsSchemaLeaks(ex.keyAnalysisLatex)}`);
      lines.push("");
    });
  }

  return lines.join("\n");
}
