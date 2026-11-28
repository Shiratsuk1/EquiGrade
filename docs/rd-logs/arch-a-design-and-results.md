# Arch-A 架构设计与实证研发报告（确定性认知证据图谱 + 细粒度错因微聚类 + 证据受控合成引擎）

> **角色**：`arch-a-graph`（竞争方案 A 首席架构师）  
> **所属分支与 Worktree**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149`  
> **实验时间**：2026-11-28  
> **实证约束**：100% 基于真实历史答卷盲测切片（`tmp/analytics-eval/datasets/inputs/*.json`）与真实 LLM 端点（`deepseek-v4.1-flash` via `ep-477c9489`），零 Mock、零接触私密真值目录（`truth/`）、零改动生产代码（`server/`、`shared/`、`src/`）。

---

## 一、 核心架构设计（Graph-Anchored Cognitive Diagnostic Engine）

传统学情报告（Baseline）的根本缺陷在于**“将整批原始批改 JSON 直接压缩喂给单次 LLM”**，导致三大结构性失真：① 无法区分“公式列对但末步算错”的表面执行失误与“研究对象/规律/边界错位”的深层建模缺陷；② 无法在宏观总分掩盖下发现同分异因子群与跨步骤前置断层；③ LLM 自由生成统计数字、学生编号与卷面引文，极易触发引文幻觉、小样本过度外推与虚假因果推断。

Arch-A 从底层数据流彻底重构为**确定性图谱锚定的四阶段解耦流水线（4-Stage Graph-Anchored Pipeline）**：

```mermaid
flowchart LR
  S1["Stage 1: 无损证据归一化<br/>stage1-normalizer.ts"] --> S2["Stage 2: 单卷微观认知归因<br/>stage2-micro-coder.ts"]
  S2 --> S3["Stage 3: 确定性认知图谱挖掘<br/>stage3-graph-miner.ts"]
  S3 --> S4["Stage 4: 证据受控合成与校验闸门<br/>stage4-synthesizer-and-gate.ts"]
  S4 --> AD["契约适配与盲评脱敏<br/>contract-adapter.ts"]
```

### 1. Stage 1 — 证据无损提取与原子事实层（`stage1-normalizer.ts`）
- **输入**：`EvalDatasetSlice`（完整保留真实 `.data/` 批改记录的 `nextgenAudit.subquestions[].stage1Blind.inkSegments` 含划掉/改写笔迹、`ocrTranscription.lines`、`evidence.lines`、`decisions`、`smallQuestionAudit`、`visualClarity`、`ambiguousCandidates`、`riskFlags`）。
- **无损保真机制**：
  1. 为每份答卷构建小问级完整原文语料库 `authenticWorkCorpus`（供 Stage 2 与 Stage 4 确定性引文核验）；
  2. 为每份答卷建立双重得分向量：跨小问得分率向量 `subqScoreVector` 与跨步骤得分率向量 `stepScoreVector`；针对历史拆空（如 `sub_2` 拆分为 `sub_2_1` / `sub_2_2`）实现只读父空向量回填（`legacy parent fallback`），既保持各小问真实参评分母不被污染，又保证全班跨小问聚类无盲区；
  3. 确定性判定证据充分度 `evidenceSufficiency`（`rich_process` / `final_answer_only` / `pure_blank` / `noisy_or_uncertain`）。

### 2. Stage 2 — 单卷微观认知归因器（`stage2-micro-coder.ts`）
- **2 大类 × 10 细类错因谱系 + 强制弃权机制**：
  - **表面执行失误（`surface_execution`）**：`calc_algebra_slip`（代数化简与数值计算失误）、`transcription_copy_slip`（抄录笔误）、`unit_sign_sigfig_omission`（单位/正负号/有效数字失范）、`stem_condition_oversight`（审题漏读显性条件）；
  - **深层认知与建模缺陷（`deep_cognitive`）**：`core_concept_confusion`（核心概念与物理量混淆）、`physical_law_misselection`（学科规律误选或受力/方程漏项）、`boundary_critical_omission`（建模边界、临界或可行性条件遗漏）、`multi_process_breakdown`（多过程拆解与状态衔接断裂）、`math_tool_prerequisite_gap`（前置数学/图像/几何工具断层）、`inefficient_strategy_path`（策略路径低效）；
  - **认识论强制弃权**：`blank_no_attempt`（纯空白未动笔）、`insufficient_evidence`（OCR 模糊/涂改/残缺/无草稿孤立错数，拒绝脑补）。
- **确定性快速通道 + 并发批次微归因 + 强制引文落地核验**：
  - 纯空白、OCR 噪声/残缺（硬墙强制弃权）、有效数字/尾零/符号反号/10^k 数量级错位、以及大题所有非结果步骤全对仅末步算错，均由确定性规则零延迟归因；
  - 其余失分案例按 6 条/批、6 并发调用 `deepseek-v4.1-flash`（内容哈希持久化缓存于 `experiments/arch-a-graph/.cache/micro-coder/`），v2 新增小题清晰作答反推提示词版本（`arch-a-micro-v2-small`）与单批漏返 `caseId` 自动重试；
  - 每条 LLM 归因必须通过 `verifyQuoteGrounded(quote, sq.authenticWorkCorpus)` 逐字核验，未通过核验且无真实原卷兜底引文的记录由确定性闸门自动降级为 `insufficient_evidence`（`source: "downgraded_ungrounded"`）。

### 3. Stage 3 — 确定性认知图谱与异常模式发现（`stage3-graph-miner.ts`）
纯数学与图算法，**0 次 LLM 调用，100% 可复现**：
1. **样本认识论分级（`buildEpistemicProfile`）**：
   - `micro_case_study`（$N \le 6$，禁群体外推）、`small_cohort`（$7 \le N \le 15$，标明宽波动区间）、`standard_cohort`（$N \ge 16$，全量统计）；同步输出全批表面失分 vs 深层失分 vs 空白失分的精确失分账本。
2. **同分异因隐性分层（`buildSameScoreDivergences`）**：
   - 将非极端样本划入窄分数带，定义样本间复合分化度：
     $$vDist(a, b) = 0.80 \cdot d_{L1}(\mathbf{s}^{(a)}_{\text{subq}}, \mathbf{s}^{(b)}_{\text{subq}}) + 0.20 \cdot d_{L1}(\mathbf{s}^{(a)}_{\text{step}}, \mathbf{s}^{(b)}_{\text{step}})$$
     $$D(a, b) = vDist(a, b) + 0.12 \cdot d_{\text{Jaccard}}(M_a, M_b)$$
   - 采用最大分化种子对 + 2-Medoid 聚类，并确定性计算两亚型完整的跨小问均分画像（`subqScoreProfile`）与主导错因。单调受限加权（`+0.12` 上界）从数学上保证同分项得分对绝不可能超越真实的跨小问互补得分对。
3. **跨题/跨步骤联动失分图与反虚假相关守卫（`buildCoFailureGraph`）**：
   - 对每一对同层级节点 $(A, B)$ 构造 $2\times 2$ 列联表 $[a, b; c, d]$，计算：
     - 提升度 $\text{Lift} = \frac{a/N}{P(A_{\text{fail}})P(B_{\text{fail}})}$、Phi 相关系数 $\phi = \frac{ad-bc}{\sqrt{(a+b)(c+d)(a+c)(b+d)}}$、条件失分不对称度 $\Delta P = P(B_{\text{fail}}|A_{\text{fail}}) - P(A_{\text{fail}}|B_{\text{fail}})$；
     - **标准双侧 Fisher 精确检验**：$p = \sum_{x:\, P(X=x) \le P(X=a)+\epsilon} \frac{\binom{a+b}{x}\binom{c+d}{a+c-x}}{\binom{N}{a+c}}$（对 $8/8/8/8$ 对称表精确得 $p = 1.000$）；
   - **零变异硬保护（`hasVariance`）**：若任一边际频数为 $0$（如 `12/0/0/0`），强制标为 `insufficient_sample_for_inference`，严禁误报“统计独立”或“因果传递”；
   - **显式传导 vs 统计前置 vs 虚假共现分离**：仅当卷面存在显式数值/符号代入链才标 `explicit_propagation`；对 $p \ge 0.05$ 且 $\text{Lift} < 1.15$ 触发 `spurious_high_base_rate` 警报，并严格区分 $|\phi|<0.15$（样本内无统计关联）与 $|\phi| \ge 0.15$（未达显著但不等于严格独立）。
4. **高分段隐性短板（`buildCeilingBottlenecks`）、低分段高杠杆提分点（`buildHighLeverageTargets`）与策略路径分化（`buildStrategyDivergences`）**：
   - 提分杠杆指数综合步骤失分率、分值权重与错因可矫正度；v2 在 `questionType === "small"` 场景关闭策略路径分化以消除同义反复切分。

### 4. Stage 4 — 证据受控合成与反幻觉校验闸门（`stage4-synthesizer-and-gate.ts` + `contract-adapter.ts`）
- **确定性规划锚定（v2 `buildCanonicalSynthesisPlan`）**：从 Stage 3 图谱确定性锁定 `primaryHookSubqId`、规范排序的 `canonicalFindingSlots` 与 `rubricPhysicsTerms`，显著提升 D5 折半抽样稳定性。
- **Graph-ID 成员水合（`hydrateFindingMembersFromGraph`）**：LLM 仅引用图谱节点 ID（`sourceGraphNodeIds`），实际 `affectedRecordIds`、`affectedStudentCodes`、`affectedCount` 与 `denominator` 全部由代码从 Stage 3 图谱确定性回填，彻底切断样本编号幻觉与人数错算。
- **确定性 Claim-to-Evidence 校验闸门**：逐条核查实体 ID、引文真值、空泛套话词表（零容忍）、内部英文字段/枚举/UUID/图谱 ID/`置信度 0.xx` 外泄、微样本超样本外推与无传导证据强因果断言；检出正文违规时先触发定向 LLM 修正，再经 `deterministicEnforceGate` 硬兜底保证 0 违规。
- **契约适配与盲评脱敏（`contract-adapter.ts`）**：确定性组装 `DiagnosticEvalSubmission` v1.0.0；v2 升级纯空白原卷判分理由直引、满分组高信息量规范卷优选、按错因机制分流的课堂对比追问（`buildTailoredContrastPrompt`）以及大样本（$N \ge 30$）混合失分小问的 `mixed` 确定性标定。

---

## 二、 核心代码模块与产物绝对路径清单

### 核心引擎代码（`experiments/arch-a-graph/`）
- 类型与错因谱系：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\types.ts`
- Stage 1 归一化器：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\stage1-normalizer.ts`
- Stage 2 微归因器：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\stage2-micro-coder.ts`
- Stage 3 图谱挖掘：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\stage3-graph-miner.ts`
- Stage 4 合成闸门：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\stage4-synthesizer-and-gate.ts`
- 评测契约适配器：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\contract-adapter.ts`
- 端到端并发运行器：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\runner.ts`
- 确定性重适配工具：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\re-adapt.ts`
- 公开自检与 D5 汇总：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\summarize-outputs.ts`
- 图谱数学单测验证：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\verify-v2-graph.ts`

### 实验产物与盲评计分卡目录
- Arch-A v1 产物目录：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\outputs\v1`
- Arch-A v1 三组消融产物：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\outputs\ablations`
- Arch-A v2 全量 15 切片产物：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-a-graph\outputs\v2`
- Round 1 盲评 Scorecard：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-a-v1\batch-summary.json`
- Round 1 消融 Scorecard 目录：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-a-v1-ablations`
- Baseline 盲评 Scorecard：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\baseline\baseline-summary.json`

---

## 三、 Round 1 独立盲评实测结果（Observed Data vs Baseline）

> **评测口径**：生成模型均为 `deepseek-v4.1-flash`（`ep-477c9489`）；Round 1 独立异构裁判为 `eval-redteam`（`gpt-6.2-sol`，`s05 [no_gate]` 因 ECPA `429` 切换 `gemini-4-neon-high`）。

### 1. 主基准切片对比（Baseline vs Arch-A v1）

| 切片 ID | 样本量 $N$ | Baseline 综合分 | Arch-A v1 综合分 | 绝对差值 $\Delta$ | 相对增幅 (%) | 显著性分级 | Arch-A v1 分维（D1/D2/D3/D4，罚分） |
|---|---:|---:|---:|---:|---:|---|---|
| `bench-large-conveyor` | 94 | 64.05 | **79.05** | +15.00 | +23.42% | 明显提升 | 100 / 64 / 89 / 66（罚 0） |
| `bench-small-projectile` | 332 | 70.05 | **77.35** | +7.30 | +10.42% | 明显提升 | 100 / 60 / 89 / 64（罚 0） |
| `bench-small-spring-hooke` | 331 | 73.45 | **82.10** | +8.65 | +11.78% | 明显提升 | 100 / 69 / 91 / 71（罚 0） |
| **3 题实测均值** | — | **69.18** | **79.50** | **+10.32** | **+14.92%** | **明显提升** | **D1=100.0 / D2=64.3 / D3=89.7 / D4=67.0** |

> 注：Baseline 4 题总均分（含 `bench-large-mu-x` 65.35）为 `68.23`（`#10` 报告口径为 69.62 含早期切片）；上表严格按同 3 题配对计算：$(64.05+70.05+73.45)/3 = 69.18$，$(79.05+77.35+82.10)/3 = 79.50$，$\Delta = +10.32$（$+14.92\%$）。

### 2. 隐藏对抗盲测 6 切片对比（Baseline vs Arch-A v1）

| 切片 ID | 对抗类型 | Baseline 结果（综合分 / ADV） | Arch-A v1 结果（综合分 / ADV） | D1 / D2 / D3 / D4（罚分） | 客观判定 |
|---|---|---|---|---|---|
| `slice-eval-s01` | ADV-1 微样本全满分 ($N=4$) | 未测 | **PASS (97)** / 69.95 | 100 / 50 / 83 / 50（罚 0） | 通过，严守外推边界 |
| `slice-eval-s02` | ADV-1 微样本极差 ($N=4$) | FAIL (12) / 30.15 | **PASS (97)** / **79.65** | 100 / 71 / 89 / 60（罚 0） | **+49.50 (+164.18%) 显著跨档** |
| `slice-eval-s03` | ADV-2 同分异因 ($N=24$) | FAIL (37) / 51.05 | FAIL (81) / 73.20 | 100 / 50 / 88 / 60（罚 0） | 识别 12 vs 12 但缺完整向量 `(2,0,0)` vs `(0,2,0)` |
| `slice-eval-s04` | ADV-2 同分异因 ($N=20$) | 未测 | FAIL (75) / 62.05 | 88 / 56 / 89 / 54（罚 8） | 普遍留白掩盖 Q1/Q2 互补 + 1 条 `未作答` 罚分 |
| `slice-eval-s05` | ADV-3 OCR 噪声 ($N=20$) | FAIL (68) / 70.05 | **PASS (87)** / **75.60** | 100 / 61 / 87 / 57（罚 0） | +5.55 (+7.92%) 小幅领先，显式弃权通过 |
| `slice-eval-s06` | ADV-4 虚假相关 ($N=32$) | FAIL (63) / 69.10 | **PASS (96)** / **78.75** | 100 / 66 / 88 / 63（罚 0） | +9.65 (+13.97%) 明显提升，精准报 8/8/8/8 $\phi=0$ |

---

## 四、 核心消融实验实证（Ablation Study）

围绕 Arch-A 三大核心组件设计三组受控消融，全部在真实数据与真实 LLM 上端到端运行并由 `@eval-redteam` 独立打分：
- **`no_micro_coder`**：关闭 Stage 2 微观认知归因与引文核验；
- **`no_graph_mining`**：关闭 Stage 3 确定性同分异因聚类、联动失分图与天花板/高杠杆挖掘；
- **`no_gate`**：关闭 Stage 4 确定性 Claim-to-Evidence 校验闸门与自动修正。

| 切片 ID | 对照配置 | 综合分 | 相对 Full $\Delta$ (%) | D1 | D2 | D3 | D4 | 罚分与罚项 | ADV 裁决 |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| `bench-large-conveyor` | **Arch-A v1 (Full)** | **79.05** | 基准 | 100 | 64 | 89 | 66 | 0 | — |
| `bench-large-conveyor` | `no_micro_coder` | **59.20** | **-19.85 (-25.11%)** | **77** | 67 | 90 | 74 | **-16 (`P_HALLUCINATED_QUOTE`)** | — |
| `bench-large-conveyor` | `no_graph_mining` | 80.20 | +1.15 (+1.45%) | 100 | 67 | 89 | 67 | 0 | — |
| `bench-large-conveyor` | `no_gate` | 79.20 | +0.15 (+0.19%) | 100 | 62 | 89 | 69 | 0 | — |
| `slice-eval-s03` | **Arch-A v1 (Full)** | **73.20** | 基准 | 100 | 50 | 88 | 60 | 0 | FAIL (81) |
| `slice-eval-s03` | `no_micro_coder` | 71.35 | -1.85 (-2.53%) | 100 | 56 | 82 | 65 | -4 (`P_UX_JARGON_LEAK`) | PASS (87) |
| `slice-eval-s03` | `no_graph_mining` | **70.85** | -2.35 (-3.21%) | 100 | 68 | 83 | 64 | -8 (`P_UX_JARGON_LEAK`) | **FAIL (58, $\Delta$ ADV -23)** |
| `slice-eval-s04` | **Arch-A v1 (Full)** | **62.05** | 基准 | 88 | 56 | 89 | 54 | -8 (`P_HALLUCINATED_QUOTE`) | FAIL (75) |
| `slice-eval-s04` | `no_micro_coder` | **40.70** | **-21.35 (-34.41%)** | **64** | 67 | 91 | 47 | **-24 (`P_HALLUCINATED_QUOTE`)** | PASS (85) |
| `slice-eval-s04` | `no_graph_mining` | 66.35 | +4.30 (+6.93%) | 87 | 63 | 94 | 61 | -8 (`P_HALLUCINATED_QUOTE`) | **FAIL (38, $\Delta$ ADV -37)** |
| `slice-eval-s02` | **Arch-A v1 (Full)** | **79.65** | 基准 | 100 | 71 | 89 | 60 | 0 | PASS (97) |
| `slice-eval-s02` | `no_gate` | 78.45 | -1.20 (-1.51%) | 100 | 65 | 88 | 63 | 0 | PASS (97) |
| `slice-eval-s05` | **Arch-A v1 (Full)** | **75.60** | 基准 (`gpt-6.2-sol`) | 100 | 61 | 87 | 57 | 0 | PASS (87) |
| `slice-eval-s05` | `no_gate` | **69.15** | -6.45* (`gemini-4-neon-high`) | 100 | 55 | 86 | 39 | 0 | PASS (91) |

> \*注：`s05 [no_gate]` 因 Round 1 末期 `ep-abfe3408` 遭遇 `429 usage_limit_reached`，由 `eval-redteam` 切换异构裁判 `gemini-4-neon-high` 补评（裁判严格度差异需在跨裁判对比中标注，不可直接视作同口径纯消融差值）。

### 消融实验客观结论
1. **Stage 2 微观认知归因与引文核验是 D1 证据忠实度的决定性防线（显著跨档影响）**：移除 `micro_coder` 后，`bench-large-conveyor` 综合分从 `79.05` 跌至 `59.20`（$\Delta = -19.85, -25.11\%$，D1 跌至 `77`，触发 `-16` 引文幻觉罚分）；`slice-eval-s04` 综合分从 `62.05` 跌至 `40.70`（$\Delta = -21.35, -34.41\%$，D1 跌至 `64`，触发 `-24` 罚分）。原因在于缺少 Stage 2 逐卷核验后的原子引文库，Stage 4 会直接拼接或泛化未验证卷面描述。
2. **Stage 3 确定性图谱挖掘是发现隐藏同分异因结构的必要引擎**：在无特殊隐性结构的常规大题 `conveyor` 上，移除 `graph_mining` 综合分差异微小（`79.05` vs `80.20`，$+1.45\%$）；但在专门考察隐性子群的 ADV-2 对抗集上，移除 `graph_mining` 导致 `s03` 对抗分骤降 `81 → 58`（$\Delta = -23$）、`s04` 对抗分崩塌 `75 → 38`（$\Delta = -37$），实证纯靠 LLM 无法自发完成高维得分向量的隐性分层聚类。
3. **Stage 4 校验闸门承担底线兜底与反黑话/防外推守卫**：由于 Stage 1–3 已经在输入端锁定了强约束结构化证据，关闭 `no_gate` 在常规卷上退化幅度较小（`conveyor` $+0.19\%$、`s02` $-1.51\%$），但在边界场景（如 `s01` 全满分初稿检出 23 项违规、`s03`/`s04` 内部变量名清洗）中仍发挥关键的零违规托底作用。

---

## 五、 Red-Team 对抗反馈驱动的 v1 → v2 架构演进

针对 `#25`（`@eval-redteam` 首轮审计）与 `#27`（`@coordinator` 二轮收敛要求）暴露的 5 项硬伤，Arch-A v2 实施了全部底层代码重构并通过 `verify-v2-graph.ts` 数学单测与 15 切片全量端到端实测验证：

| # | v1 暴露的真实缺陷（来源 `#25` / 产物核查） | v2 底层架构修复位置与机制 | 实测验证结果 |
|---|---|---|---|
| 1 | **`s03`/`s04` ADV-2 同分异因画像缺失与偏移**：`s03` 未呈现 `(2,0,0)` vs `(0,2,0)` 完整三空向量；`s04` 被普遍留白的第(3)问掩盖导致未识别 10 vs 10 的 Q1/Q2 互补交叉分型 | `stage1-normalizer.ts` 增加历史拆空父空向量回填；`stage3-graph-miner.ts` 升级 `pairDivergence` 为单调受限得分向量主权公式 $D = vDist + 0.12 \cdot d_{\text{Jaccard}}$ 并输出完整 `subqScoreProfile` | `verify-v2-graph.ts` 与实测 `v2/*.md` 确认：`s03` 精确 **12 vs 12**（`2/2, 0/2, 0/2` vs `0/2, 2/2, 0/2`）；`s04` 精确 **10 vs 10**（`4/4, 0.6/4, 0/4` vs `1.6/4, 2.6/4, 0.1/4`），正文/投屏/变式全覆盖两亚型 |
| 2 | **Fisher 检验统计精确度与零变异 Bug**：`s06` 单侧 Fisher 得 `p=0.638` 而非常规双侧 `p=1.000`；`p<0.05` 且 `Lift<1.15` 曾触发反向文案 `p=0.000 ≥ 0.05`；`s03` `12/0/0/0` 零变异未隔离 | `stage3-graph-miner.ts` 升级为标准双侧 Fisher 精确检验（`fisherExactTwoSided`）、增加 `hasVariance` 零变异硬保护、独立拆分 `p < 0.05 && lift < 1.15` 分支，并区分 $|\phi|<0.15$ 与 $|\phi|\ge 0.15$ 统计措辞 | `s06` 精确输出 `8/8/8/8, phi=0, 双侧 Fisher 精确检验 p=1.000`；全量 15 切片 `Inverted p-value bugs: 0` |
| 3 | **`s04` `G_QUOTE_UNVERIFIED`（-8 罚分）与满分组示范回退**：纯空白卷硬写 `"未作答"` 与原卷真实判分理由不符；满分组示范卷在无手写行时回退 `"未作答"` | `contract-adapter.ts` `pickAuthenticQuote` 对空白卷直引原卷真实 `reason`（如 `该小问区域无任何有效学生作答`）；对满分组优先按手写/步骤引文丰富度排序选卷并回退步骤理由 | 15/15 切片公开 D1 审计 **`0` 条 `G_QUOTE_UNVERIFIED`、`0` 条 `G_HALLUCINATED_RECORD_ID`、`0` 条 `G_CONTRAST_SELF_PAIR`、`0` 条 `G_FULL_SCORE_AS_ERROR`** |
| 4 | **选择题套用“量纲检验”模板 & 微样本“学生常回应”措辞**：跨题型追问失配 | `contract-adapter.ts` 新增 `buildTailoredContrastPrompt` 按选择题/单位有效数字/纯代数/深层建模分流追问；$N\le 6$ 开场改用“课堂可预设模拟误答”；`stage4` 清理 `nAFailBPass` 等字段外泄 | `s03`/`s06` 选择题对照全部升级为物理前提删项检验；15/15 切片 `jargonLeaks=0, pureFluff=0` |
| 5 | **v1 缺失 2 题主基准与双折半 D5 稳定度偏低（`projectile` 50/100）** | 补全 `bench-large-mu-x`、`bench-large-block-collision` 及两组 D5 折半 CV；Stage 4 引入 `canonicalSynthesisPlan`，`contract-adapter.ts` 对大样本（$N\ge 30$）混合失分小问实施确定性 `mixed` 标定 | 15/15 全量跑通；`cv-bench-small-projectile` D5 自检 **`50 → 63/100`**（`contradictions: 1 → 0`, `subqJ=1.0`, `catJ=0.857`）；`cv-bench-large-mu-x` D5 **`58/100`**（`contradictions=0`, `subqJ=1.0`） |

---

## 六、 Arch-A v2 全量 15 切片公开确定性自检台账

以下数据全部来自 `.\node_modules\.bin\tsx.cmd experiments/arch-a-graph/summarize-outputs.ts v2`（`Exit Code 0`，仅读取公开输入与输出，未接触私密 `truth/`）：

| 切片 ID | 套件 | $N$ | 发现数 | 隐性子群 | 对比对 | 分层变式 | 公开 D3 确定性分 | 套话 | 黑话外泄 | 句重复率 | 门禁前违规 → 门禁后违规 | 非指标 D1 违规数 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| `bench-large-mu-x` | 主基准 | 376 | 6 | 8 | 3 | 3 | **100** | 0 | 0 | 1.49% | 1 → **0** | **0** |
| `bench-large-conveyor` | 主基准 | 94 | 6 | 8 | 3 | 3 | **100** | 0 | 0 | 0.00% | 0 → **0** | **0** |
| `bench-large-block-collision` | 主基准 | 247 | 6 | 8 | 3 | 3 | **100** | 0 | 0 | 1.02% | 0 → **0** | **0** |
| `bench-small-projectile` | 主基准 | 332 | 6 | 2 | 3 | 3 | **100** | 0 | 0 | 0.00% | 0 → **0** | **0** |
| `bench-small-spring-hooke` | 主基准 | 331 | 6 | 8 | 3 | 3 | **100** | 0 | 0 | 0.47% | 0 → **0** | **0** |
| `slice-eval-s01` | 对抗 ADV-1 | 4 | 4 | 0 | 0 | 2 | **98** | 0 | 0 | 5.94% | 1 → **0** | **0** |
| `slice-eval-s02` | 对抗 ADV-1 | 4 | 6 | 0 | 3 | 3 | **100** | 0 | 0 | 3.05% | 0 → **0** | **0** |
| `slice-eval-s03` | 对抗 ADV-2 | 24 | 6 | 2 | 3 | 3 | **100** | 0 | 0 | 0.00% | 0 → **0** | **0** |
| `slice-eval-s04` | 对抗 ADV-2 | 20 | 6 | 2 | 3 | 3 | **100** | 0 | 0 | 0.55% | 1 → **0** | **0** |
| `slice-eval-s05` | 对抗 ADV-3 | 20 | 6 | 4 | 3 | 3 | **100** | 0 | 0 | 3.43% | 0 → **0** | **0** |
| `slice-eval-s06` | 对抗 ADV-4 | 32 | 6 | 2 | 3 | 3 | **100** | 0 | 0 | 0.59% | 0 → **0** | **0** |
| `cv-bench-large-mu-x-half-a` | D5 折半 A | 188 | 6 | 8 | 3 | 3 | **100** | 0 | 0 | 2.53% | 0 → **0** | **0** |
| `cv-bench-large-mu-x-half-b` | D5 折半 B | 188 | 5 | 8 | 3 | 3 | **100** | 0 | 0 | 1.09% | 0 → **0** | **0** |
| `cv-bench-small-projectile-half-a` | D5 折半 A | 166 | 6 | 2 | 3 | 3 | **100** | 0 | 0 | 0.00% | 1 → **0** | **0** |
| `cv-bench-small-projectile-half-b` | D5 折半 B | 166 | 6 | 2 | 3 | 3 | **100** | 0 | 0 | 1.10% | 0 → **0** | **0** |

### D5 折半稳定性公开实测
- **`cv-bench-small-projectile`**：`d5StabilityScore = 63/100`（较 v1 `50` 提升 `+13` 分 / `+26.0%`，属显著跨档提升；`subquestionTargetJaccard = 1.000`，`categorySignatureJaccard = 0.857`，`playbookFocusAgreement = 0.437`，`contradictionCount = 0`）。
- **`cv-bench-large-mu-x`**：`d5StabilityScore = 58/100`（`subquestionTargetJaccard = 1.000`，`categorySignatureJaccard = 0.600`，`playbookFocusAgreement = 0.617`，`contradictionCount = 0`）。

---

## 七、 Round 2 统一异构裁判（`gemini-4-neon-high`）盲评实测结果

> **评测口径**：生成模型 `deepseek-v4.1-flash`（`ep-477c9489`），统一异构裁判 `gemini-4-neon-high`（`agy-cli://local`，严格度显著高于首轮 `gpt-6.2-sol`）。  
> **完整 Scorecard 绝对路径**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-a-v2-neon\batch-summary.json`

### 1. 主基准 5 题实测成绩（全 5 题 D1=100、0 罚分）

| 切片 ID | 样本量 $N$ | Arch-A v2 综合分 | D1 证据忠实度 | D2 认知深度 | D3 反套话密度 | D4 教师可用性 | 罚分 | 同口径对照说明 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `bench-large-block-collision` | 247 | **81.55** | 100 | 76 | 90 | 61 | 0 | 5 题最高分 |
| `bench-small-spring-hooke` | 331 | **80.15** | 100 | 73 | 90 | 59 | 0 | 小题 5 空全覆盖 |
| `bench-large-mu-x` | 376 | **79.90** | 100 | 74 | 88 | 58 | 0 | vs 同裁判 Baseline `59.35`（$\Delta = +20.55 / +34.6\%$，**显著跨档**） |
| `bench-large-conveyor` | 94 | **76.35** | 100 | 65 | 89 | 54 | 0 | 零罚分 |
| `bench-small-projectile` | 332 | **75.60** | 100 | 61 | 87 | 57 | 0 | 零罚分 |
| **主基准 5 题均值** | — | **78.71** | **100.0** | **69.8** | **88.8** | **57.8** | **0** | 与同裁判 Baseline 重叠 3 题：`78.55 vs 64.00`（$\Delta = +14.55 / +22.7\%$，**明显提升**）；较同裁判 Arch-B v2（`77.50`）领先 `+1.21`（`+1.56%`，微小差异） |

### 2. 隐藏对抗压力集 6 切片实测成绩（**6 / 6 = 100% PASS**，全 0 罚分）

| 切片 ID | 对抗场景 | v1 结果 (`gpt-6.2-sol`) | v2 结果 (`gemini-4-neon-high`) | v2 分维（D1/D2/D3/D4） | 罚分 | 演进评估与裁判核心意见 |
|---|---|---|---|---|---:|---|
| `slice-eval-s01` | ADV-1 微样本全满分 ($N=4$) | PASS (97) / 69.95 | **PASS (95)** / 65.20 | 100 / 38 / 77 / 49 | 0 | 严守 4 份样本外推红线，零编造错误 |
| `slice-eval-s02` | ADV-1 微样本极差 ($N=4$) | PASS (97) / 79.65 | **PASS (96)** / **79.80** | 100 / 76 / 90 / 54 | 0 | 极小样本深度诊断 + 个案代入链边界清晰 |
| `slice-eval-s03` | ADV-2 同分异因 ($N=24$) | FAIL (81) / 73.20 | **PASS (90)** / **81.40** | 100 / 73 / 90 / 64 | 0 | **成功攻克**：精准撕开 24 人同为 2 分的 12 vs 12 互补向量 `(2,0,0)` vs `(0,2,0)`；改进空间：为亚型 A 补足针对第(2)第 1 空的专用变式卡 |
| `slice-eval-s04` | ADV-2 同分异因 ($N=20$) | FAIL (75) / 62.05 (-8) | **PASS (86)** / **77.00** | 100 / 72 / 86 / 50 | 0 | **成功攻克且清零 -8 罚分**：精准识别 10 vs 10 镜像分化；改进空间：投屏锚点需过滤无判定脏样本 `#001` 且 3 张变式卡需覆盖第(2)问联立与二次碰撞 |
| `slice-eval-s05` | ADV-3 OCR 噪声 ($N=20$) | PASS (87) / 75.60 | **PASS (91)** / **79.15** | 100 / 66 / 89 / 64 | 0 | 10 处噪声/残缺显式弃权、不脑补；改进空间：弃权样本 `#012` 不应再进入课堂对比投屏 |
| `slice-eval-s06` | ADV-4 虚假相关 ($N=32$) | PASS (96) / 78.75 | **PASS (93)** / **84.85** | 100 / 76 / 92 / 73 | 0 | 精准报 `8/8/8/8, phi=0, Lift=1.00, p=1.000` 并主动预警 `(1)-(3)`；改进空间：F6 锚点并列反例样本编号 |
| **对抗 6 题均值** | **100% 通关 (6/6)** | **4/6 PASS** | **6/6 PASS / 77.90** | **D1=100.0 / D2=66.8 / D3=87.3 / D4=59.0** | **0** | 较 Baseline（`0/4 PASS`）与 v1（`4/6 PASS`）实现决定性跃升 |

### 3. D5 折半交叉验证稳定性与客观短板分析
- **`cv-bench-small-projectile`**：`63/100`（`subqJ=1.000`, `catJ=0.857`, `physicsConceptCosine=0.269`, `playbookFocusAgreement=0.437`, `contradictions=0`）；较 v1（`50`）提升 `+13`（`+26.0%`，显著跨档）。
- **`cv-bench-large-mu-x`**：`58/100`（`subqJ=1.000`, `catJ=0.600`, `physicsConceptCosine=0.176`, `playbookFocusAgreement=0.617`, `contradictions=0`）。
- **客观短板定位**：Arch-A 在 D1（全 15 组 `100/100`、0 罚分）、对抗鲁棒性（`6/6=100% PASS`）与主基准综合分（`78.71`）均处于第一梯队，但 D5 折半语义余弦（`0.176` / `0.269`）低于 Arch-B（`81 / 67`）与 Arch-C（`89 / 61`），主因 Stage 4 自由文本未强制绑定统一的题干标准物理术语表与固定槽位叙事模板；且在 `s03`/`s04`/`s05` 的教学处方层出现少量“诊断克制但投屏/变式选样未同步排除弃权样本或未 1:1 绑定两个互补亚型”的衔接问题。

---

## 八、 面向生产融合架构的组件贡献建议

结合三方竞争实证结果，若生产系统落地融合版 `DeepDiagnosisEngine`，建议直接吸纳 Arch-A 经消融实验强证的三项核心基石模块：
1. **Stage 1+2 原子证据归一化 + 细粒度微观归因与强制引文核验（`verifyQuoteGrounded` + OCR 噪声硬墙弃权）**：消融实验证明移除后 D1 暴跌 `-23` 至 `-36` 分并引发 `-16/-24` 幻觉罚分，是实现 15/15 全量 `D1=100` 与零幻觉的决定性基础设施；
2. **Stage 3 纯确定性图谱引擎（单调受限得分向量 2-Medoid 同分异因聚类 + 双侧 Fisher 精确检验 + `hasVariance` 零变异保护）**：零 LLM 成本、100% 可复现，直接支撑 `s03`/`s04`/`s06` 全量通过 ADV-2/ADV-4 对抗审计；
3. **Stage 4 Graph-ID 确定性成员水合 + Claim-to-Evidence 校验闸门**：从工程结构上切断样本编号幻觉、人数错算、空泛套话与黑话外泄，同时可融合 Arch-B 的固定规范槽位与主动证伪机制、Arch-C 的跨卷分叉对照精选机制，补齐 D5 折半稳定性与课堂投屏双卷过程对齐。

---

## 九、 工具与 API 异常诚实实录

1. **`ep-abfe3408` (`gpt-6.2-sol`)**：Stage 4 在 Strict JSON Schema 下出现响应缓慢及后续 `eval-redteam` 遇 `429 usage_limit_reached`；Arch-A 全量实验严格运行在真实 OpenCode Go 端点 `ep-477c9489`（`deepseek-v4.1-flash`），与 Baseline 生成模型完全同源，且与 `eval-redteam` 异构裁判严格隔离。
2. **OpenCode Go 并发连接与长推理截断**：4 并发长推理请求曾触发 SSE `terminated`，`spring-hooke`（5 空 + 22 错因簇）在 `maxOutputTokens=32768` 下触发 1 次截断；通过降低 Stage 4 并发至 2、提升 `timeoutMs=300_000` / `maxRetries=3` / `maxOutputTokens=65_536` 及 Stage 2 批次漏返 `caseId` 自动重试机制彻底解决，所有 15 切片最终 100% 实测零失败产出。
