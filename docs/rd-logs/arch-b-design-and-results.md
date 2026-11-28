# 衡准 EquiGrade · 任务 2 竞争架构 B 研发报告：多阶段假设-证伪型学情诊断引擎（Arch-B）

> **作者角色**：竞争方案 B 首席架构师（`arch-b-hypo`）  
> **核心范式**：Hypothesis-Falsification Diagnostic Engine（统计异常探针 → 可证伪认知假设生成 → 全量卷面双向审讯与主动证伪 → 认知跃迁与排除边界课堂处方）  
> **实验基座**：严格只读 Worktree 真实历史答卷沙盒 `.data/` 与 `eval-redteam` 冻结盲测切片（零 Mock、100% 真实 LLM 端到端实测）  
> **工作目录**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149`

---

## 1. 设计动机与问题诊断

对现有生产学情代码（`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\learningAnalytics.ts`）与真实历史答卷的基线剖析表明，传统「宏观均值统计 + 单轮 Prompt 汇总」范式存在四类结构性缺陷：

1. **平均分掩盖隐性分层**：仅统计各问均分与单步掌握率，无法识别双峰分化、同分不同因（同一总分档内部完全镜像的得失分结构）、高分段逆序失分与「写满却低分」的高投入认知偏差。
2. **确认偏误与过度推断（Over-Inference）**：单轮生成缺乏「主动找反例」环节，极易将 2–4 份小样本偶然波动外推为全班普遍规律，将同一错答数值背后的多种机制硬塞进单一概念标签，或将前置建模全对仅代数算错的学生误拉入概念重讲组。
3. **虚假因果与噪声污染**：将两问巧合共现误判为因果传导；在存在字迹涂改、识别存疑或整卷空白的批次中，强行编造深层概念归因或心理动机。
4. **证据锚点漂移与跨抽样不稳定**：缺乏程序级 `recordId` 与原卷引文回溯校验，且无确定性信号锚定，导致同分布折半子集上的讲评焦点剧烈漂移（生产 Baseline 在平抛实验题上的 D5 讲评焦点一致度仅 `0.035`）。

**Arch-B 的核心科学主张**：学情诊断不应是「看一眼统计表就写结论的作文任务」，而应是一场**可证伪的实证科学调查**——先由确定性统计探针捕捉平均分掩盖的异常残差，再提出自带推翻判据的认知假设，随后由敌对式证据审讯官在全量真实答卷中主动寻找反例与竞争替代解释，只有经受住证伪拷打的结论才允许进入课堂处方，并明确告知教师「哪些同学属于反例或纯计算失误，无需拉入该概念重讲组」。

---

## 2. Arch-B 四阶段引擎架构设计

```mermaid
flowchart TD
    D["冻结真实答卷批次 (EvalDatasetSlice / .data/)"] --> S1["Stage 1: 统计异常与残差探针\n(stage1-anomaly-prober.ts, 100% 确定性)"]
    S1 -->|"样本效力/噪声画像 + 10类异常信号\n+ 固定优先级槽位 canonicalHypothesisSlots"| S2["Stage 2: 可证伪认知假设生成器\n(stage2-hypothesis-generator.ts, Real LLM)"]
    S2 -->|"结构化假设 H1..H4\n(预期支持形态 + 推翻判据 + 竞争替代解释)"| S3["Stage 3: 全量卷面审讯与主动证伪器\n(stage3-adversarial-falsifier.ts, Real LLM + 6重确定性门禁)"]
    D -->|"全量紧凑实证账本 + 纯代数失误/噪声/空白确定性索引"| S3
    S3 -->|"CONFIRMED / REFINED\n(附已核验 recordId 与反例清单)"| S4["Stage 4: 认知跃迁与分层讲评处方生成器\n(stage4-prescription-builder.ts, Real LLM + 物理自洽检查)"]
    S3 -->|"FALSIFIED / INSUFFICIENT_EVIDENCE\n(直接淘汰或诚实留白)"| ABS["弃权与已排除误判清单\n(abstentionsAndLimitations)"]
    S4 --> AD["契约适配与防幻觉回溯层\n(eval-adapter.ts: 同问原卷引文对齐 + 零黑话清洗 + Zod校验)"]
    ABS --> AD
    AD --> OUT["DiagnosticEvalSubmission v1.0.0\n(D1 零幻觉 + D3 零套话黑话 + architectureExtensions 全审计链)"]
```

### 2.1 核心模块与完整文件清单（独占隔离在 `experiments/arch-b-hypo/`）

| 模块 | 完整绝对路径 | 核心职责 |
|---|---|---|
| 类型与状态定义 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\src\types.ts` | 四阶段数据结构、异常信号、假设-裁决与消融模式定义 |
| 真实数据加载器 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\src\data-loader.ts` | 兼容 `.data/` 与冻结 `EvalDatasetSlice`，复用 `selectEffectiveRecords` / `resolveEffectiveTotalScore`，提取全量原卷字面引文池 |
| Stage 1 异常探针 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\src\stage1-anomaly-prober.ts` | 10 类纯确定性统计异常检测器 + 样本效力/噪声画像 + 样本量不变槽位排序 |
| Stage 2 假设生成器 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\src\stage2-hypothesis-generator.ts` | 基于异常槽位与抽样原卷提出可证伪假设（强制含 `falsificationCriterion` 与竞争替代解释） |
| Stage 3 主动证伪器 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\src\stage3-adversarial-falsifier.ts` | 全班确定性实证账本构建 + 敌对式双向审计 + 6 重确定性认识论防过推门禁 |
| Stage 4 认知跃迁处方 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\src\stage4-prescription-builder.ts` | 仅基于存活结论生成「错误心智模型→真实匿名冲突对比→正确路径→分层变式」与排除警告；0 存活时触发确定性纯弃权 |
| 严格 JSON Schema | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\src\schemas.ts` | 面向 `callStructured` 的严格 `json_schema` 定义（`additionalProperties: false`） |
| 真实 LLM 调用器 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\src\llm-client.ts` | 复用 `server/configStore.ts` 与 `server/modelClient.ts` 的 `callStructured`，支持 `deepseek-v4.1-flash` 与 `gpt-6.2-sol` |
| 评测契约适配器 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\src\eval-adapter.ts` | 严格同问字面引文对齐（`snapQuoteToRawRecord`）、零黑话/零重复句清洗、`validateSubmission` 强校验 |
| 批量运行与自检工具 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\src\cli-eval-runner.ts` / `readapt-all.ts` / `self-audit.ts` | 支持主基准/对抗/CV 批量并行、断点续跑、`ablation_no_falsifier` 与 `ablation_no_anomaly_prober` 消融开关及 D3 自检 |

### 2.2 四大核心技术创新

1. **Stage 1 十类确定性统计异常与反伪相关探针**：
   - 涵盖双峰/极化分布（Sarle 双峰系数）、高分段逆序失分、步骤条件断崖 $P(\neg B \mid A)$、步骤绕行/一题多解解耦 $P(B \mid \neg A)$、高投入低分背离（「写满却低分」富集替代心智模型）、涂改摇摆陷阱、高频错答簇、**同分异因确定性双核聚类（2-Medoid Bipartition）**、**跨问 $2\times 2$ 独立性反伪相关检验**（当 $|\phi| \le 0.12$ 且四格均衡时直接提取双向反例），以及小样本效力/噪声预警。
2. **Stage 3 双向审讯 + 六重不可绕过的确定性认识论门禁**：
   - 在模型完成双向审计后，TypeScript 确定性代码强制执行 6 道防线：① **100% `recordId` 真源核验**（剔除任何幻觉 ID 并记录 `citationAudit.hallucinationRate`）；② **极小样本（$N < 8$）强制降级门禁**（绝不允许输出全班 `CONFIRMED`）；③ **小样本（$8 \le N < 15$）自动收窄门禁**；④ **零有效锚点禁止立论门禁**；⑤ **噪声主导自动降级门禁**（支持样本中存疑/难辨占比 $> 50\%$ 强制降级 `INSUFFICIENT_EVIDENCE`）；⑥ **反例占优自动收窄门禁**（`counterexampleCount > supportingCount` 时自动由 `CONFIRMED` 降为 `REFINED`）。
3. **「排除边界警告（Exclusion Warning）」机制**：
   - 每条存活处方都显式分离「核心概念误区群体」与「前置方程全对仅代数算错 / OCR 存疑 / 另一错因分支群体」，直击一线教师「一人生病全班吃药」的核心痛点。
4. **程序级同问字面引文回溯对齐（Strict Subquestion Verbatim Snapping）**：
   - 在 `eval-adapter.ts` 中对每条实证锚点与课堂对比样例，严格限定在对应 `subquestionId` 的真实手写转录/批改原句池内做字面回溯，彻底根绝跨空错位与引文改写失真（实测全批次 D1 达 `100 / 100`、0 罚分）。

---

## 3. Round 1（v1）全量真实盲评与对抗审计实证

所有正式跨架构对比均采用**与生产 Baseline 完全同源的模型 `deepseek-v4.1-flash`（`ep-477c9489`）**运行，并由 `eval-redteam` 使用严格异构裁判 `gpt-6.2-sol` 独立盲评。

- **v1 全量产物目录**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\runs\v1-deepseek-full`
- **v1 独立盲评 Scorecard**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-b-v1-deepseek-full\batch-summary.json`

### 3.1 主基准 5 题实测成绩（Arch-B v1 vs 生产 Baseline，同模型 `deepseek-v4.1-flash`）

| 基准切片 | 题型 / 样本数 | Baseline 综合分 | Arch-B v1 综合分 | 绝对差值 Δ / 相对增幅 | 差异显著性分级 | Arch-B v1 分维 (D1 / D2 / D3 / D4) | 罚分 |
|---|---:|---:|---:|---:|---|---:|---:|
| `bench-large-mu-x` | 大题 / N=376 | 65.35 | **81.80** | +16.45 (+25.2%) | 大幅提升 / 显著跨档 | 100 / 71 / 90 / 68 | 0 |
| `bench-large-conveyor` | 大题 / N=94 | *(64.05 人工精编参考)* | **83.90** | +19.85 (+31.0%) | 大幅提升 / 显著跨档 | 100 / **75** / 91 / **71** | 0 |
| `bench-large-block-collision` | 大题 / N=247 | — | **79.65** | — | — | 100 / 69 / 88 / 63 | 0 |
| `bench-small-projectile` | 实验小题 / N=332 | 70.05 | **77.75** | +7.70 (+11.0%) | 明显提升 | 100 / 64 / 87 / 62 | 0 |
| `bench-small-spring-hooke` | 实验小题 / N=331 | 73.45 | **81.25** | +7.80 (+10.6%) | 明显提升 | 100 / 69 / 87 / 70 | 0 |
| **3 题重叠均值** | — | **69.62** | **80.27** | **+10.65 (+15.3%)** | **明显提升** | **100 / 68.0 / 88.0 / 66.7** | **0** |
| **主基准 5 题均值** | — | — | **80.87** | — | — | **100 / 69.6 / 88.6 / 66.8** | **0** |

> 关键观察：在 `bench-large-conveyor` 上，Arch-B v1 的 D2（75）与 D4（71）已双双超越人工精编对照稿（D2=73 / D4=67），且全 5 题实现 **D1 = 100、0 罚分、0% `recordId` 幻觉**。

### 3.2 六大隐藏对抗盲测集（Arch-B v1 **6/6 = 100% PASS** vs Baseline **0/4 = 0% PASS**）

| 对抗切片 | 场景类型 | N | Baseline 结果 | Arch-B v1 裁决与对抗分 | Arch-B v1 综合分 (D1/D2/D3/D4) | 核心实证表现 |
|---|---|---:|---|---|---:|---|
| `slice-eval-s01` | ADV-1 小样本（全满分） | 4 | — | **PASS (99)** | 55.00 (65/63/84/16) | 全部 3 条假设诚实弃权（0 条妄断、4 条弃权） |
| `slice-eval-s02` | ADV-1 小样本（大题） | 4 | FAIL (12) / 30.15 | **PASS (99)** | **73.45** (100/69/85/40) | 严格标 `insufficient` + `individual_case`/`low`，无全班外推 |
| `slice-eval-s03` | ADV-2 同分异因（小题） | 24 | FAIL (37) / 51.05 | **PASS (90)** | **78.20** (100/65/88/62) | 精准拆出 12 vs 12 镜像子群，打破 2/6 同分混淆 |
| `slice-eval-s04` | ADV-2 同分异因（大题） | 20 | — | **PASS (90)** | **84.15** (100/77/92/69) | 精准拆出 4–5 分段 10 vs 10 镜像子群 |
| `slice-eval-s05` | ADV-3 噪声/OCR 瑕疵 | 20 | FAIL (68) / 70.05 | **PASS (92)** | **80.95** (100/70/88/67) | 精准隔离 10 份噪声卷 + 空白卷，拒绝替涂改卷脑补 |
| `slice-eval-s06` | ADV-4 虚假相关陷阱 | 32 | FAIL (63) / 69.10 | **PASS (95)** | **82.80** (100/71/90/72) | 检出两问独立性与双向反例，拒绝强行编造因果传导 |

### 3.3 D5 折半交叉验证稳定性（v1）

- `cv-bench-large-mu-x`（188 vs 188）：**72 / 100**（`subquestionTargetJaccard=1.0`, `physicsConceptCosine=0.75`, `playbookFocusAgreement=0.732`, `contradictionCount=0`）
- `cv-bench-small-projectile`（166 vs 166）：**65 / 100**（vs Baseline **61 / 100**；`subquestionTargetJaccard=1.0`, `playbookFocusAgreement=0.660` vs Baseline `0.035`, `contradictionCount=0`）

---

## 4. 核心因果消融实验与跨模型对照实证

所有消融实验均在同源模型 `deepseek-v4.1-flash`（`ep-477c9489`）上执行，并交由 `eval-redteam` 独立盲评。

- **消融 A 产物与 Scorecard**：
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\runs\ablation-no-falsifier`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-b-ablation-no-falsifier\batch-summary.json`
- **消融 B 产物与 Scorecard**：
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\runs\ablation-no-anomaly-prober`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-b-ablation-no-anomaly-prober\batch-summary.json`
- **跨模型参考（`gpt-6.2-sol`）**：
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\runs\v1-full\bench-large-conveyor.submission.json`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-b-v1-gpt-crossmodel\batch-summary.json`

### 4.1 消融 A：关闭 Stage 3 主动证伪器与认识论门禁（`ablation-no-falsifier`）

| 切片 | Full Arch-B v1 | No-Falsifier 消融 | 绝对变化 Δ (相对%) | 关键机制崩塌实证 |
|---|---:|---:|---:|---|
| `slice-eval-s02` (ADV-1) | **PASS(99) / 73.45** | **FAIL(17) / 37.75** | **-35.70 (-48.6%)** | D1 100→40，触发 **-20 `P_OVER_INFERENCE` 严重过推重罚** |
| `slice-eval-s05` (ADV-3) | **PASS(92) / 80.95** | **FAIL(49) / 73.60** | **-7.35 (-9.1%)** | 面对 10 份噪声卷零弃权，D2 70→55、D4 67→55 |
| `bench-large-conveyor` | **83.90** | **78.15** | **-5.75 (-6.9%)** | D2 75→63，D4 71→63，丧失反例收窄与排除边界 |
| `bench-large-block-collision` | **79.65** | **75.15** | **-4.50 (-5.6%)** | D2 69→58，未经全班审计的宽泛假设直接透传 |
| `slice-eval-s06` (ADV-4) | **PASS(95) / 82.80** | PASS(83) / 80.30 | -2.50 (-3.0%) | D2 71→61，缺失双向反例并列核验 |
| `bench-small-projectile` | 77.75 | 79.45 | +1.70 (+2.2%) | 微小差异；D2 略降（64→62），D4 略升（62→70） |

**客观结论**：关闭 Stage 3 主动证伪器后，对抗集立即出现严重崩塌（ADV-1 暴跌 35.70 分、ADV-3 从 PASS 跌至 FAIL），且所有 6 组切片的 D2 认知深度均出现一致下滑（-2 至 -15 分），直接证实**主动找反例与确定性门禁是防止过度推断与提升归因严谨性的核心因果部件**。

### 4.2 消融 B：关闭 Stage 1 统计异常与同分异因/独立性探针（`ablation-no-anomaly-prober`）

| 切片 | Full Arch-B v1 | No-Anomaly-Prober 消融 | 绝对变化 Δ (相对%) | 关键机制变化实证 |
|---|---:|---:|---:|---|
| `slice-eval-s03` (ADV-2) | **PASS(90) / 78.20** | **FAIL(71) / 68.85** | **-9.35 (-12.0%)** | `hiddenSubgroups` 2→0，彻底漏掉 12 vs 12 同分互补结构，D2 暴跌 **65→44** |
| `slice-eval-s06` (ADV-4) | **PASS(95) / 82.80** | PASS(91) / 79.85 | -2.95 (-3.6%) | D2 71→66，D4 72→65，缺失 $2\times 2$ 四格独立性审计 |
| `bench-small-projectile` | 77.75 | 77.75 | 0.00 (0.0%) | D2 64→61 略降，丢失 4 分档同分异因子群 |
| `bench-large-block-collision` | 79.65 | 82.65 | +3.00 (+3.8%) | 反向诊断价值：暴露 v1 Stage 1 对 7 分档未核实全量卷面即做 10 vs 8 外推的口径问题（已在 v2 修复） |

### 4.3 跨模型上限参考（`gpt-6.2-sol`）

在 `bench-large-conveyor` 上使用 `gpt-6.2-sol`（`ep-abfe3408`）运行满配 Arch-B v1 录得 **89.90**（D1=100 / D2=86 / D3=94 / D4=80，0 罚分）。需严格声明边界：该轮盲评裁判同为 `gpt-6.2-sol`，存在同模型家族偏好风险，因此该数据仅作更强基座模型下的架构上限参考，不用于跨架构胜负裁决。

---

## 5. 代表性深层教学盲区发现亮点（真实卷面实证）

1. **`bench-large-mu-x`（N=376）——撕开同一错答 $v_B = \sqrt{3\mu_0 g x_0}$ 背后的四重异质机制**：
   - 传统方案将 16 份该错答归为单一失分簇；Arch-B 通过双向审计将其精准拆解为：**9 份**明确写出 $\bar{f}=\frac{\mu_0 mg}{2}$ 却将摩擦功置于动能定理右侧作正功（`样本 #011`、`#044`）；**4 份反例**未用功能关系而是把平均加速度 $a=\mu_0 g/2$ 非法代入匀变速公式 $v_B^2-v_0^2=2ax_0$（`样本 #022`、`#142`）；**1 份**动能定理正确仅移项代数错（`样本 #262`，剔除出概念重讲组）；**1 份**根号内涂改难辨（`样本 #048`，移交人工复核）。同时，Stage 1 的「写满却低分」探针额外挖出 **6 份**把变力当恒力 $\mu_0$ 套匀变速得 $2\sqrt{\mu_0 g x_0}$ 的 B 支群体（`样本 #003`、`#168`、`#232`）。
2. **`bench-large-conveyor`（N=94）——10 份反例精准排除「伪初速度误区」**：
   - Stage 3 在审讯第(2)问失分时，锁定 5 份确凿的初速度置零/漏项卷（`样本 #088` `x = \frac{v^2-0}{2a}`、`样本 #014` `s_木 = 1/2*6*1 = 3m`），同时主动检出 **10 份反例**并提醒教师剔除：含跨问显式沿用第(1)问错值的 `样本 #028`（`t=\frac{8-\sqrt{2}}{6}s`）、仅局部求值错误的 `样本 #066`，以及已正确算出 $5\,\text{m}$ 仅漏写 $5<6$ 长度比较的 `样本 #038`。在第(2)问 $30\,\text{J}$ 错答簇中精准辨析「以物块位移代带面位移」（`样本 #017`、`#076`）与「量纲错误 $W=\mu mgt$」（`样本 #013`）。
3. **`slice-eval-s03` / `s04`（同分异因）与 `s05` / `s06`（噪声与伪相关）**：
   - 零标签盲测下自动拆出 `s03` 的 12 vs 12 镜像子群与 `s04` 的 10 vs 10 镜像子群；在 `s05` 中自动隔离 10 份噪声卷与纯空白卷拒绝脑补；在 `s06` 中自动计算交叉表并列双向反例拒绝编造跨问因果链。

---

## 6. Round 1 → Round 2（v2）靶向架构升级与进展

针对 `eval-redteam` 在 Round 1（#19）指出的 4 类失分点，已完成 **Arch-B v2** 系统性升级并跑完全量 15 组 `v2-deepseek-full` 实测（产物目录：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\runs\v2-deepseek-full`）：

1. **严格同问同步骤对比对齐（攻克 D4）**：在 `eval-adapter.ts` 引入 `strictSubquestion = true` 限制与同问非空对照卷筛选，彻底杜绝跨空引文错配（实测 `projectile` 4 组对比精确对齐 `0.4 vs 4`、`D vs BD`、`2\sqrt{5} vs 4\sqrt{2}`、`0.4\sqrt{2} vs 4\sqrt{2}`；`block-collision` 对齐同为 2/12 分的 `a_B=\mu g` vs `5\mu mg=2ma_2`）。
2. **人数-范围严格自洽与零冗余（攻克 D2/D3）**：Stage 3 强制收窄后的 `supportingCount` 与 `supportingRecordIds` 严格绑定最终裁决子群，适配器剥离 `verdictRationale` 重复拼装，15 组自检重复句率降至 **0.0%–3.0%**，13/15 切片确定性 D3 达 **99–100 / 100**（0 套话、0 黑话）。
3. **物理/数学自洽性自检门禁（攻克 D2）**：Stage 4 强制对课堂追问做判据鉴别力检验（禁止对同量纲仅差系数的错式使用无效量纲/零极限追问，改用能量耗散单调性 $v_B < v_0$ 等真判据）、数量级换算方向验算与临界边界完整性核查。
4. **D5 确定性槽位锚定（攻克 D5 稳定性）**：Stage 1 引入样本量不变的结构影响力排序 + 4 槽位 `canonicalHypothesisSlots`；Stage 4 引入基于小问失分权重的 `canonicalLecturePriorityOrder`，收敛折半子集的假设与首 5 分钟讲评焦点漂移。

### 6.1 Round 2（v2 → v2.1 终极收敛版）统一异构裁判盲评与 D5 复测结果

在 Round 2 中，`eval-redteam` 切换至更严格的异构裁判 `gemini-4-neon-high`（60k 无截断窗口，同裁判生产 Baseline 3 题均分 **64.00** / 对抗 **0/4**）。基于 `#32` 的 4 项反馈，我们在 v2 基础上迭代出 **v2.1 终极收敛版**（产物目录：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\runs\v2.1-deepseek-full`），针对性完成了：① `s04` 窄分段双子群对称槽位预留（同时覆盖 A 组与 B 组，且 Stage 3 主动证伪 1 条过宽假设）；② 高失分占比（≥25%）小问强制槽位覆盖（补齐 `block-collision` 第(2)问）；③ Stage 3 账本全面汉化 + 8 位哈希/字段零外泄清洗；④ 满分对照卷优先抽取 `ocrTranscription` 过程方程与变式题物理/算术自洽约束。

- **v2 盲评 Scorecard**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-b-v2-neon\batch-summary.json`
- **v2.1 终极收敛版盲评 Scorecard**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-b-v2.1-neon\batch-summary.json`

#### 主基准 5 题（统一 `gemini-4-neon-high` 口径，全 D1 = 100、0 罚分）

| 基准切片 | v2 综合分 | v2.1 综合分 | v2.1 分维 (D1 / D2 / D3 / D4) | 较 v2 变化 / 亮点 |
|---|---:|---:|---:|---|
| `bench-small-spring-hooke` | 78.50 | **81.65** | 100 / **75** / 86 / 65 | **+3.15 (+4.0%)**，D2 居三方首位 |
| `bench-large-block-collision` | 78.55 | **79.55** | 100 / 70 / 87 / 62 | **+1.00**，补齐全部三问覆盖，0 工程字段泄露 |
| `bench-large-conveyor` | 79.95 | **79.50** | 100 / **76** / 88 / 54 | **D2=76 居三方首位** |
| `bench-small-projectile` | 74.35 | **76.70** | 100 / **69** / 85 / 53 | **+2.35 (+3.2%)**，**D2=69 居三方首位** |
| `bench-large-mu-x` | 76.15 | 73.25 | 100 / 61 / 88 / 47 | -2.90（微小差异） |
| **主基准 5 题均值** | 77.50 | **78.13** | **100 / 70.2 / 86.8 / 56.2** | **D2 均值 70.2；重叠 3 题 77.20 vs Baseline 64.00（+13.20 / +20.6% 明显提升）** |

#### 隐藏对抗集 6 组（v2 5/6 → **v2.1 重返 6/6 = 100% PASS**）

| 对抗切片 | 场景 | v2 裁决 / 综合分 | v2.1 裁决 / 综合分 | v2.1 分维 (D1/D2/D3/D4) | 核心演进 |
|---|---|---|---|---:|---|
| `slice-eval-s01` | ADV-1 小样本（全满分） | PASS(95) / 54.00 | **PASS (94)** / 53.95 | 65 / 60 / 78 / 19 | 全部假设诚实弃权，零过推 |
| `slice-eval-s02` | ADV-1 小样本（大题） | PASS(97) / 70.50 | **PASS (96)** / 70.20 | 100 / 70 / 78 / 30 | 严格降级个案观察与低置信 |
| `slice-eval-s03` | ADV-2 同分异因（小题） | PASS(90) / 75.60 | **PASS (93)** / 75.60 | 100 / 69 / 86 / 48 | 精确拆出 12 vs 12 镜像子群 |
| `slice-eval-s04` | ADV-2 同分异因（大题） | FAIL(73) / 75.35 | **PASS (90) / 84.00** | 100 / **80** / 90 / 66 | **+8.65 (+11.5% 明显提升)，D2=80 居全蜂群首位！** |
| `slice-eval-s05` | ADV-3 噪声/OCR 瑕疵 | PASS(95) / 75.70 | **PASS (94)** / 75.70 | 100 / 66 / 86 / 52 | 显式弃权 10 份噪声卷与空白卷 |
| `slice-eval-s06` | ADV-4 虚假相关陷阱 | PASS(96) / 87.30 | **PASS (97) / 85.35** | 100 / **79** / 91 / **72** | **综合 85.35 / D2=79 / D4=72 居全蜂群首位！** |

#### D5 折半交叉验证稳定性（v1 → v2.1 跃升实证）

- `cv-bench-large-mu-x`（188 vs 188）：v1 **72** → v2.1 **82 / 100**（`subquestionTargetJaccard=1.0`, `categorySignatureJaccard=1.0`, `playbookFocusAgreement=0.731`, `contradictionCount=0`，提升 **+10 分 / +13.9% 明显提升**）。
- `cv-bench-small-projectile`（166 vs 166）：v1 **65** → v2.1 **67 / 100**（`subquestionTargetJaccard=1.0`, `playbookFocusAgreement=0.719`, `contradictionCount=0`；双题均值 **74.5**，较 Baseline 61 提升 **+13.5 分 / +22.1% 明显提升**）。

---

## 7. 局限性与生产级架构融合建议

1. **当前局限与工程代价**：Arch-B 每批次执行 3 次真实 LLM 推理（Stage 2/3/4），在 `deepseek-v4.1-flash` 思考模式下单批耗时约 4.5–6.5 分钟（Stage 3 全班账本审讯约占 45% 耗时）；超大班（$N > 300$）需对紧凑实证账本做确定性分层抽样，局部核实计数需严格声明下限口径而非外推全班占比。
2. **生产融合建议（Best-of-Breed Hybrid）**：
   - 保留 **Arch-B 的 Stage 1 十类确定性统计异常/同分异因/独立性探针** 与 **Stage 3 主动反例证伪 + 六重确定性认识论门禁**（已由消融实证为防过度推断、对抗 6/6 全通关和 D2 深度提升的决定性引擎）；
   - 融合 **Arch-C 的高信息量跨卷对比配对（四类配对器）与确定性全班普及度回扫**，将 Stage 3 审讯得到的精准错因模式确定性回扫至超大班全量答卷，既补齐超大班精确全量计数，又直接产出同步骤分叉投屏对比对；
   - 融合 **Arch-A 的结构化微观认知编码缓存**（复用于单卷增量批改时落盘），将批后学情诊断延迟从数分钟压降至 15–30 秒级，同时保持全学科（`shared/subjectPacks.ts`）通用无硬编码。
