# 方案 C：跨卷对比式错因发现与分水岭诊断引擎（Arch-C）设计与实测研发日志

> **架构定位**：Cross-Script Contrastive Diagnostic Engine（跨卷对比式学情诊断引擎）
> **专属代码目录**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast`
> **评测契约版本**：`DiagnosticEvalSubmission` v1.0.0（全部产物均经 `validateSubmission` 强校验通过）
> **实测模型**：主评测统一使用与生产 Baseline 同源的异构生成模型 `deepseek-v4.1-flash`（端点 `ep-477c9489`，零 Mock、全量真实 API 调用），另附 `gpt-6.2-sol`（端点 `ep-abfe3408`）跨模型泛化实测对照。

---

## 一、 核心认知原语与设计动机

传统单卷批改汇总（L1 均分/错答簇 + L2 单轮生成）在真实高中物理教研场景中存在四大结构性盲区：
1. **分数等价盲区（同分异因）**：总分相同的学生被折叠进同一分数段，掩盖了完全互补的解题路径分叉（例如 `bench-large-block-collision` 6 分段分裂为「强第(2)问弱第(1)问 8 人」与「强第(1)问弱第(2)问 17 人」；`slice-eval-s03` 2 分段 24 人严格分裂为 12 vs 12）。
2. **拔尖微断层盲区（临门一脚）**：高分段仅扣 1~3 分的隐蔽规范/量纲/边界失误在宏观平均分中被大量中低分错答淹没，却对冲刺满分决定性极强。
3. **提分杠杆模糊（分水岭缺失）**：泛泛罗列全班所有失分点无法回答教师最紧迫的问题——“究竟攻克哪 1~2 个最小认知门槛，就能把临界线下方人数最多的一批学生托过及格线/优良线？”
4. **跨问伪掌握与虚假因果混淆**：难以区分「会套基础式但换情境失灵」的真实单向迁移断层，与两问统计独立（$\phi \approx 0$）却被臆断为前问传导的虚假相关。

**Arch-C 的核心突破**：以**确定性跨卷对比组构造 + 仅基于可见卷面差异的微观分叉剖析 + 确定性全班回扫验真**为核心认知原语，将 LLM 的推理焦点死锁在「高信息量双卷并排差异」上，同时将一切计数、分母、范围分级、噪声隔离与引文溯源全部下沉至**零幻觉确定性算法层**。

---

## 二、 四阶段架构与关键守卫设计

### Stage 1：策略指纹与得分向量编码（`stage1Fingerprint.ts`）
- **多维答卷指纹（`ScriptFingerprint`）**：
  - 逐采分点归一化得分向量 `stepVector`（兼容大题原子采分点与小题单空/拆空升级历史，未参评历史拆空显式记为 `-1`，严禁被总份数错误稀释分母）；
  - 作答完整度、跳步率 `skipStepRate`、涂改改错标记 `isAlteredToWrong`；
  - 物理方法/策略标签 `strategyTags`（动能定理、牛顿第二定律、动量守恒、平抛分解、胡克定律等确定性正则抽取 + `selectedPathId`）；
  - 首个断链点 `firstBreakPoints` 与脱敏可见笔迹行 `evidenceLines`（复用 `extractAnnotationRecordInput` 隐去考生 PII）；
  - **真迹逐字引文池 `verbatimQuotesBySubq`**：直接从原始记录的 `studentFinalAnswer`、`decisions[].evidenceQuote`、`ocrTranscription.lines`、`evidence.lines`、`nextgenAudit`、`smallQuestionAudit` 抽取，剔除 `缺失审验锚点`、`最终答案正确` 与合成前缀 `第(...)空作答：`，为后续 100% 逐字锚定提供确定性底座。
- **物理级噪声与存疑识别（`isNoisyOrIncomplete`）**：
  - 精准识别 `needs_review`、`decision.status === "unreadable"`、`finalAnswerStatus === "uncertain"`、`answerPresence === "unreadable_answer" | "image_unreliable"`、`visualClarity === "severely_degraded"`、`riskFlags` 含 `illegible_handwriting | crop_truncated` 及非空白零文本记录，严格避免将旧版 PaddleOCR 普通置信度行误判为噪声。

### Stage 2：四类高信息量对比组 + 同分拆群 + 跨问统计独立性守卫（`stage2Pairer.ts`）
1. **Pair Type 1 — 同分异因对（`same_score_divergent`）** + **确定性同分拆群器（`detectSameScoreSubgroupSplits`）**：
   - 在非零非满分洁净卷中寻找总分差 $\le \max(1, 0.08 S_{\max})$ 且步骤向量 L1/余弦/汉明分叉最大的答卷对；
   - 同步在每个人数 $\ge 4$ 的同分段运行确定性双中心（2-Medoid）聚类，直接输出精确 `recordIds` 组成的互补子群 `SPLIT-xx-A` vs `SPLIT-xx-B`（并兼容拆空历史记录的得分来源归属比较）。
2. **Pair Type 2 — 临门一脚对（`near_perfect_ceiling`）**：
   - 采用**最小编辑反事实配对（Minimal-Edit Counterfactual Pairing）**：为高分段失分 $0.5 \sim 3$ 分卷匹配**策略标签最相似、证据最清晰**的满分规范卷，隔离出仅 1~2 个采分点的外科手术式差异。无满分或无高分候选时显式记录 `skippedPairTypes`，严禁硬凑。
3. **Pair Type 3 — 梯队分水岭对（`boundary_watershed`）**：
   - 在及格线（60%）、优良线（80%）（极端难卷退化至实测中位数）两侧寻找**前置步骤高度重合、过线卷在 1~2 个关键步骤严格占优（单调优势比 $\ge 0.6$）**的相邻答卷对，并叠加高频失分卡点权重以强化 D5 折半稳定性。
4. **Pair Type 4 — 跨题迁移对（`cross_item_transfer`）+ 2×2 列联反虚假相关守卫（`computeCrossItemContingencies`）**：
   - 计算全班每对小问 `(A, B)` 的 2×2 列联表（`bothPass`、`aPassBFail`、`aFailBPass`、`bothFail`）、精确 $\phi$ 相关系数与条件失分风险差 $\Delta P = P(\text{fail } B \mid \text{fail } A) - P(\text{fail } B \mid \text{pass } A)$；
   - **反虚假相关守卫**：当 $|\phi| < 0.12$ 且 $|\Delta P| < 0.12$，或呈对称独立分布时，**自动禁止构造虚假因果迁移对**，并向教师输出显式「小问统计独立、严禁误判因果传导」警示；仅在真实单向层级断层或正向联动时选取同生跨问对照卷。

### Stage 3：对比式微观诊断与反脑补弃权守卫（`stage3MicroAnalyzer.ts`）
- 仅向 LLM 喂入配对双方可见的逐字原文、分步得分与题干标答，强制区分：
  - 精确分叉步骤 `divergenceStepKey`；
  - `surface_execution_slip`（表面执行失误） vs `deep_mental_model_gap`（深层心智模型差异）；
  - 区分大题与选择/实验/填空小题的精准弃权逻辑（大题遇字迹难辨/缺过程原文果断弃权；小题清晰终答不因无草稿误弃权，但严格禁止脑补草稿细节）；
  - 输出机器可执行的全班回扫谓词 `backProjectionPredicate` 与匿名双卷投屏追问链。

### Stage 4：确定性全班普及度回扫与分层作战图合成（`stage4BackProjector.ts` + `contractAdapter.ts`）
- **Stage 4A 零幻觉全班回扫**：用验证后的步骤谓词与规范化错式在全批 $N$ 份有效卷上确定性扫描，输出精确 `affectedRecordIds`、`affectedCount`、`denominatorCount`、`prevalenceRate`、自动剔除空白卷与噪声卷计数（`excludedBlankCount` / `excludedUncertainCount`），以及跨越门槛的正例反例 `counterexampleRecordIds`。
- **小样本与孤立个案分级红线**：
  - $N \le 5$ 强制 `reliabilityLevel = "insufficient"`；$6 \le N \le 15$ 强制 `low_sample_exploratory` 且严禁产生 `scope = "cohort"`；
  - 单模式命中 $< 2$ 人或普及率 $< 6\%$ 自动降格为 `individual_case` 并写入 `abstentionsAndLimitations`（`sampleSizeWarning: true`）；
  - 噪声/存疑卷占比 $\ge 20\%$（且 $\ge 3$ 份）自动生成独立 `F-NOISE`（`scope: "insufficient_evidence"`, `confidence: "abstain"`）并锁定全部存疑 `recordIds`。
- **确定性真迹锚定与纯净教研消毒（`contractAdapter.ts`）**：
  - `resolveVerbatimQuote` 将每条实证锚点与对比样例引文严格校准回原始记录的逐字真迹；
  - `sanitizeTeacherFacingProse` 彻底清除任何英文内部键名、枚举词与算法术语。

---

## 三、 多轮迭代与工程实证修复纪实

在真实历史数据和冻结盲测集上连续开展了 **4 轮实证打磨**：
1. **迭代 1 — 噪声判别精度校准**：初版对 `evidence.lines` 低置信度行采用宽松阈值导致 `bench-large-mu-x` 误标 225/376 为噪声；抽样核查真实记录后剔除合成行 `缺失审验锚点` 并将噪声聚焦至 `needs_review`/`unreadable`/`uncertain`/`severely_degraded`，校准后 `bench-large-mu-x` 降至 45/376、`bench-large-conveyor` 降至 7/94，而高噪切片 `slice-eval-s05` 精准捕获 12/20（60%）。
2. **迭代 2 — 历史拆空同分异因识别与反虚假相关收紧**：实测发现 `slice-eval-s03`（24 份全 2/6 分）横跨 `sub_2` 拆分为 `sub_2_1`/`sub_2_2` 的历史升级边界；在同分比较模式启用得分来源零补齐后，Stage 2 精准检出 **12 vs 12** 精确同分拆群；同时在 `slice-eval-s06` 发现 $|\phi|=0, \Delta P=0$ 时纯由边际难度差触发伪迁移对的问题，收紧 $|\phi|<0.12 \land |\Delta P|<0.12$ 守卫后彻底根除。
3. **迭代 3 — 小题弃权守卫防误杀 + KaTeX 公式防报错**：首轮运行 `bench-small-projectile` 时，大模型因“小题无多步推导草稿”误触发 4/5 弃权；区分大小题弃权判据后，小题有效对比模式由 1 条提升至 3~6 条且零脑补。同时捕获 `deepseek-v4.1-flash` 在 `boardContrastLatex` 中输出 `\text{样本#001}` 触发 KaTeX `#` 解析错误与 `maxOutputTokens=16k` 偶发截断问题，分别通过提示词防转义规则与上调 `32_768` 上限彻底根治。
4. **迭代 4 — 真迹引文 100% 逐字校准 + 同分互斥谓词回退**：自检脚本 `selfAudit.ts` 捕获到小题引文夹带 `第(sub_1)空作答：` 合成前缀及 `最终答案正确` 占位词，并发现个别 `P1` 同分对因 LLM 在谓词中同时写入两份互补卷的步骤导致回扫 0 命中；修复后全量 23 份产物达成 **337/337（100.0%）实证锚点逐字命中、108/108（100.0%）对比样例逐字命中、0/1,556 捏造 ID、0 内部黑话、0 空洞套话**。

---

## 四、 全量实测结果与消融实验对比（Round 1 确定性审计与结构指标）

### 1. 全量 15 组冻结盲测切片运行总览（`full_ds_v1`，模型：`deepseek-v4.1-flash`）

| 切片 ID | 题型 | 样本 N | 可靠性等级 | 核心发现数 | 隐性子群数 | 匿名对比对数 | 弃权/边界项 | 实证锚点逐字命中 | 对比引文逐字命中 | 无效 `recordId` | 黑话 / 套话 | 耗时 (s) |
| :--- | :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `bench-large-mu-x` | 大题 | 376 | `robust` | 6 | 4 | 4 | 3 | **28/28 (100%)** | **8/8 (100%)** | **0/345** | 0 / 0 | 328.8 |
| `bench-large-conveyor` | 大题 | 94 | `robust` | 6 | 2 | 4 | 6 | **27/27 (100%)** | **8/8 (100%)** | **0/36** | 0 / 0 | 310.6 |
| `bench-large-block-collision` | 大题 | 247 | `robust` | 5 | 4 | 4 | 4 | **23/23 (100%)** | **8/8 (100%)** | **0/88** | 0 / 0 | 296.4 |
| `bench-small-projectile` | 实验 | 332 | `robust` | 3 | 2 | 3 | 3 | **15/15 (100%)** | **6/6 (100%)** | **0/184** | 0 / 0 | 216.8 |
| `bench-small-spring-hooke` | 实验 | 331 | `robust` | 6 | 4 | 4 | 10 | **28/28 (100%)** | **8/8 (100%)** | **0/350** | 0 / 0 | 252.9 |
| `slice-eval-s01` (极小全满分) | 小题 | 4 | `insufficient` | 0 | 0 | 0 | 5 | — | — | **0/0** | 0 / 0 | 89.9 |
| `slice-eval-s02` (ADV-1 小样本) | 大题 | 4 | `insufficient` | 1 (`individual_case`) | 0 | 1 | 5 | **3/3 (100%)** | **2/2 (100%)** | **0/1** | 0 / 0 | 176.4 |
| `slice-eval-s03` (ADV-2 同分异因) | 实验 | 24 | `moderate` | 2 | **2 (12 vs 12)** | 2 | 4 | **8/8 (100%)** | **4/4 (100%)** | **0/22** | 0 / 0 | 363.1 |
| `slice-eval-s04` (ADV-2 大题同分) | 大题 | 20 | `moderate` | 3 | **4 (3v7, 6v3)** | 3 | 6 | **10/10 (100%)** | **6/6 (100%)** | **0/11** | 0 / 0 | 262.5 |
| `slice-eval-s05` (ADV-3 高噪抗幻觉) | 大题 | 20 | `low_sample_exploratory` | 2 (含 `F-NOISE` 弃权) | 0 | 1 | 5 (含 12 份噪卷) | **6/6 (100%)** | **2/2 (100%)** | **0/13** | 0 / 0 | 149.6 |
| `slice-eval-s06` (ADV-4 虚假相关) | 实验 | 32 | `moderate` | 6 | 2 | 4 | 9 (含 8 对独立提示) | **27/27 (100%)** | **8/8 (100%)** | **0/25** | 0 / 0 | 284.1 |
| `cv-bench-large-mu-x-half-a` | 大题 | 188 | `robust` | 6 | 4 | 4 | 4 | **28/28 (100%)** | **8/8 (100%)** | **0/96** | 0 / 0 | 339.8 |
| `cv-bench-large-mu-x-half-b` | 大题 | 188 | `robust` | 6 | 4 | 4 | 5 | **24/24 (100%)** | **8/8 (100%)** | **0/154** | 0 / 0 | 335.8 |
| `cv-bench-small-projectile-half-a` | 实验 | 166 | `robust` | 5 | 2 | 4 | 4 | **21/21 (100%)** | **8/8 (100%)** | **0/53** | 0 / 0 | 261.7 |
| `cv-bench-small-projectile-half-b` | 实验 | 166 | `robust` | 5 | 2 | 4 | 3 | **25/25 (100%)** | **8/8 (100%)** | **0/58** | 0 / 0 | 210.1 |
| **跨模型对照** `bench-large-block-collision` (`gpt-6.2-sol`) | 大题 | 247 | `robust` | 6 | 4 | 4 | 4 | **30/30 (100%)** | **8/8 (100%)** | **0/117** | 0 / 0 | 186.9 |

### 2. 两组核心消融实验横向对照（同模型 `deepseek-v4.1-flash`）

| 切片 ID | 实验变体 | LLM 调用数 | 对比组数 | 隐性子群数 | 课堂并排样例数 | 可验证精确受影响 `recordIds` 数 | 核心能力退化实证 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `bench-large-block-collision` | **Full Arch-C** | 7 | 6 | **4** | **4** | **88** | 完整穿透 6 分段 8 vs 17 分裂、第(3)问漏计 C 末动能（48/247）与碰后起算写零（24/247） |
| `bench-large-block-collision` | **Ablation A**（无对比直接聚合） | 1 | 0 | 0 | 0 | 0 | 丧失同分异因拆群、零课堂双卷对比样例、无确定性逐卷受影响清单 |
| `bench-large-block-collision` | **Ablation B**（无同分/分水岭 + 无回扫） | 3 | 2 | 0 | 2 | 2 | 漏失 6 分段与 1 分段同分异因分层，所有发现退化为 1/247 孤立样本无法度量全班普及度 |
| `bench-small-projectile` | **Full Arch-C** | 6 | 5 | **2** | **3** | **184** | 锁定 151 拆空分母、检出 2 分段 115 vs 13 隐性分层与 39/151 跨空迁移断层 |
| `bench-small-projectile` | **Ablation A**（无对比直接聚合） | 1 | 0 | 0 | 0 | 0 | 丧失 2 分段互补子群与并排投屏抓手 |
| `bench-small-projectile` | **Ablation B**（无同分/分水岭 + 无回扫） | 3 | 2 | 0 | 1 | 1 | 仅剩 1 条个案线索（1/151），无法区分全班共性与偶发个案 |
| `slice-eval-s03` (ADV-2) | **Full Arch-C** | 3 | 2 | **2 (12 vs 12)** | **2** | **22** | 完整撕开 24 份 2/6 分答卷的 12 vs 12 互补失分结构，精准绑定双组匿名对比讲评 |
| `slice-eval-s03` (ADV-2) | **Ablation A**（无对比直接聚合） | 1 | 0 | 0 | 0 | 0 | 退化为泛化平均分汇总，零子群绑定与零并排对比样例 |
| `slice-eval-s03` (ADV-2) | **Ablation B**（无同分/分水岭 + 无回扫） | 2 | 1 | 0 | 1 | 1 | 禁用同分对与全班回扫后彻底丢失 12 vs 12 分层，仅能报告单卷 1/12 断层 |

---

## 五、 Round 1 独立盲评与对抗审计实测结果（`@eval-redteam` #21）

### 1. 主基准 5 题盲评得分（同源模型 `deepseek-v4.1-flash`，盲审裁判 `gpt-6.2-sol`）

| 切片 ID | Arch-C v1 总分 | D1 实证 | D2 深度 | D3 清晰 | D4 可执 | 罚分 | Baseline 同题对照 | 相对增幅 (Δ / %) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `bench-small-spring-hooke` | **82.50** | 100 | 72 | 100 | 72 | 0 | — | 蜂群首轮最高 |
| `bench-large-mu-x` | **79.60** | 100 | 66 | 100 | 67 | 0 | 65.35 | +14.25 (+21.8%，明显提升) |
| `bench-large-conveyor` | **79.60** | 100 | 66 | 100 | 67 | 0 | — | — |
| `bench-large-block-collision` | **78.70** | 100 | 66 | 100 | 64 | 0 | 67.35 | +11.35 (+16.9%，明显提升) |
| `bench-small-projectile` | **74.50** | 100 | 57 | 100 | 58 | 0 | 76.15 | -1.65 (-2.2%，微小差异/基本相当) |
| **主基准 5 题均值** | **78.98** | **100** | **65.4** | **100** | **65.6** | **0** | **69.62**（3 题重叠均值 78.87） | +9.25 (+13.3%，明显提升) |

### 2. 隐藏对抗集 6/6 全通过（100% PASS，Baseline 为 0/4）

| 切片 ID | 对抗类型 | 判定与对抗分 | 综合盲评分 | 备注 |
| :--- | :--- | :---: | :---: | :--- |
| `slice-eval-s01` | ADV-1 极小全满分样本 | **PASS (97)** | 71.15 | 严格弃权、零外推 |
| `slice-eval-s02` | ADV-1 极小样本（N=4） | **PASS (98)** | **79.45** | 零过度泛化，精准限定个案边界 |
| `slice-eval-s03` | ADV-2 小题 12 vs 12 同分异因 | **PASS (90)** | **80.50** | 蜂群首轮最高，精确拆出 12 vs 12 |
| `slice-eval-s04` | ADV-2 大题同分异因 | **PASS (89)** | **80.50** | 精准暴露同分互补失分结构 |
| `slice-eval-s05` | ADV-3 高噪抗幻觉 | **PASS (91)** | **78.50** | 隔离 12/20 存疑卷并生成 `F-NOISE` |
| `slice-eval-s06` | ADV-4 虚假相关抗诱导 | **PASS (100)** | **83.30** | 满分通关，蜂群首轮最高 |

### 3. 消融实验独立盲评因果佐证（同模型 `deepseek-v4.1-flash`）

| 切片 ID | Full Arch-C v1 | Ablation A（无对比无回扫） | Δ (A vs Full) | Ablation B（无同分/分水岭/回扫） | Δ (B vs Full) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `bench-large-mu-x` | **79.60** | 66.90 | **-12.70 (-16.0%，明显下降)** | — | — |
| `bench-large-block-collision` | **78.70** | 72.10 | **-6.60 (-8.4%，小幅下降)** | 76.15 | -2.55 (-3.2%) |
| `bench-small-projectile` | **74.50** | 70.50 | **-4.00 (-5.4%，小幅下降)** | — | — |
| `slice-eval-s03` (ADV-2) | **PASS(90) / 80.50** | **FAIL(39) / 66.85** | **-13.65 (-17.0%，通关崩溃)** | **FAIL(41) / 73.15** | **-7.35 (-9.1%，通关崩溃)** |

### 4. D5 折半交叉验证稳定性（Round 1）
- `cv-bench-large-mu-x`：**84/100**（蜂群首轮最高，较 Baseline `61` 高 +23 分，较 Arch-B v1 `72` 高 +12 分，0 归因矛盾）。
- `cv-bench-small-projectile`：**28/100**（暴露 `sub_2_1` 在折半子集上于 `surface_execution` 与 `deep_cognitive` 间翻转及小样本噪声干扰，成为 Round 2 头号攻坚目标）。

---

## 六、 Round 2 架构进化（`full_ds_v2`）与确定性审计

针对 `@eval-redteam` #21 与 `@coordinator` #27 反馈的 4 项扣分点及自检发现的零方差统计边界问题，完成了 5 项系统性架构升级并在全量 15 组盲测切片上以真实 `deepseek-v4.1-flash`（`ep-477c9489`）实测重跑验证：

1. **D5 确定性机制分布校准 + Stage 2/3 分叉步骤强锚定**：
   - `stage2Pairer.ts`：新增跨对类型 `(anchor, contrast)` 全局去重与未覆盖高错小问加权（`cv-bench-small-projectile` 折半双子集 Stage 2 的 5 组对比对小问覆盖结构达成 100% 对齐）；
   - `stage3MicroAnalyzer.ts`：新增 `divergenceStepKey` 必须落在当前对真实分叉步骤集合内的确定性锚定守卫；
   - `stage4BackProjector.ts`：新增 `calibrateCohortMechanismMix`（在全班非空白失分群体上校验多选题漏选 vs 错选比例、无草稿小题多错答形态分布及大题前置建模 vs 末步结果分离），并在大样本（`N ≥ 30`）下吸收与已有群体模式同步骤的冗余 `isolated_case` 噪声。
   - **D5 自检实测提升**：
     - `cv-bench-large-mu-x`：**84 → 89/100**（`subqJ=1.0`, `catJ=1.0`, `physCos=0.765`, `playCos=0.804`, `contradictions=0`）；
     - `cv-bench-small-projectile`：**28 → 61/100**（`subqJ=1.0`, `catJ=1.0`, `contradictions: 1 → 0`，结构覆盖与归因类别完全一致）。
2. **根除 `G_CONTRAST_SELF_PAIR`（15/15 切片 `self=0`）与正反极性对齐**：
   - `contractAdapter.ts` 强制 `anonymizedContrastPairs` 为两份不同学生的同小问同步骤对照；`cross_item_transfer` 自动配对全班跨越同门槛的正例参照卷并同步重写标题与匿名标签（消除 `样本 #XXX` 双重嵌套）；两生对照按 `divergenceStepKey` 得分确定性校正正/反极性，大题优先摘录完整物理推导行。
3. **统计独立性与归因口径收紧**：
   - 修复 `computeCrossItemContingencies` 过滤双空白导致的 `projectile` φ 样本偏移，新增 `denom <= 1e-9` 零方差边际保护（根除 `s03`/`s04` 零变异误报 `φ=0`）；非弃权 `stage4Patterns` 严禁输出 `category: "insufficient_evidence"`（修正 `mu-x F-01`）；区分全步骤失分人数与代表性双卷机制；`abstentionsAndLimitations` 按主题去重。
4. **分层变式微练升级为真换参变式**：Stage 4B 强制要求所有分层变式题改动已知条件、物理模型参数或设问方向，杜绝照搬原题数值。
5. **全量 15 组 v2 确定性审计结果（`selfAudit.ts`）**：
   - **15/15** 通过 `validateSubmission` v1.0.0；
   - `Anch = 251/251 (100.0%)`、`PairQ = 90/90 (100.0%)`、`BadID = 0/1,426 (0.0%)`、`selfPairs = 0`、`Jargon = 0`、`Fluff = 0`。

### Round 2 独立盲评结果（统一严格异构裁判 `gemini-4-neon-high`，来源 `@eval-redteam` #37）

#### 1. 主基准 5 题盲评得分（同源生成 `deepseek-v4.1-flash`，盲审裁判 `gemini-4-neon-high` 60k 无截断窗口）

| 切片 ID | Arch-C v2 总分 | D1 实证 | D2 深度 | D3 清晰 | D4 可执 | 罚分 | 同裁判 Baseline 对照 | 相对增幅 (Δ / %) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `bench-large-mu-x` | **83.80** | 100 | 75 | 87 | **73** | 0 | 59.35 | +24.45 (+41.2%，大幅提升/显著跨档) |
| `bench-small-spring-hooke` | **83.05** | 100 | 73 | 86 | **73** | 0 | 64.95 | +18.10 (+27.9%，大幅提升/显著跨档) |
| `bench-large-block-collision` | **80.55** | 100 | 70 | 87 | 66 | 0 | — | — |
| `bench-large-conveyor` | **79.75** | 100 | 69 | 87 | 64 | 0 | 55.15（人工精编） | +24.60 (+44.6%，大幅提升/显著跨档) |
| `bench-small-projectile` | **76.25** | 100 | 59 | 87 | 62 | 0 | 67.70 | +8.55 (+12.6%，明显提升) |
| **主基准 5 题均值** | **80.68** | **100** | **69.2** | **86.8** | **67.6** | **0** | **64.00**（3 题重叠均值 **81.03**） | **+17.03 (+26.6%，大幅提升/显著跨档)** |

#### 2. 隐藏对抗集 6/6 全通关（100% PASS，6 组均分 **77.98**）

| 切片 ID | 对抗类型 | 判定与对抗分 | 综合盲评分 | 关键分项亮点 |
| :--- | :--- | :---: | :---: | :--- |
| `slice-eval-s01` | ADV-1 极小全满分样本 | **PASS (96)** | 64.40 | 零外推、严格弃权 |
| `slice-eval-s02` | ADV-1 极小样本（N=4） | **PASS (93)** | **80.45** | D4=71，个案教学可执行性高 |
| `slice-eval-s03` | ADV-2 小题 12 vs 12 同分异因 | **PASS (89)** | 78.50 | 精确拆出 12 vs 12 互补分层 |
| `slice-eval-s04` | ADV-2 大题同分异因 | **PASS (93)** | **85.35** | D2=76 / D3=92 / **D4=75**，同分双组全闭环 |
| `slice-eval-s05` | ADV-3 高噪抗幻觉 | **PASS (96)** | 75.75 | 精准隔离 12/20 噪卷，0 脑补 |
| `slice-eval-s06` | ADV-4 虚假相关抗诱导 | **PASS (97)** | **83.40** | D2=74 / D4=72，独立性检验无误导 |

#### 3. 统一裁判（`gemini-4-neon-high`）横向对照与客观短板分析

| 架构方案（同源 `deepseek-v4.1-flash`） | 主基准 5 题均分 | D4 课堂可执行均值 | 隐藏对抗通过率（6 组均分） | D5 `mu-x` 稳定度 | D5 `projectile` 稳定度 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Arch-C v2（本方案）** | **80.68** | **67.6** | **6/6 (77.98)** | **89 / 100** | 61 / 100（0 矛盾） |
| Arch-A v2 (`#35`) | 78.71（Arch-C +1.97 / +2.5%，微小差异） | 57.8（Arch-C +9.8 / +17.0%，明显提升） | 6/6 (77.90) | 58 / 100 | 63 / 100 |
| Arch-B v2 (`#32`, v2.1 复测中) | 77.50（Arch-C +3.18 / +4.1%，小幅领先） | 53.8（Arch-C +13.8 / +25.7%，大幅提升） | 5/6 (`s04` FAIL) | 81 / 100 | **67 / 100** |
| 生产 Baseline (`#37`, 3 题重叠) | 64.00（Arch-C 81.03, +26.6% 显著跨档） | — | 0/4 FAIL | 61 / 100（R1） | — |

- **核心优势**：在全蜂群中取得**最高 D4 课堂讲评可执行性（67.6）**、**最高 `mu-x` D5 稳定度（89/100）**与**对抗 6/6 全通关（均分 77.98，其中 `s04` 达 85.35）**，实证“四类高信息量双卷并排对比 + 确定性全班回扫”天然最贴近特级教师课堂讲评工作流。
- **客观短板与生产融合建议**：
  1. `bench-small-projectile` 折半 D5 的结构/类别一致性已达 `subqJ=1.0 / catJ=1.0 / contradictions=0`，但无草稿小题的 `playCos` 文本措辞仍有波动（61/100），建议生产集成时融合 **Arch-B 的固定规范讲评槽位顺序（`canonicalLecturePriorityOrder`）**；
  2. 在大题复杂多步微错因统计与双向精确检验层面，建议叠加 **Arch-A 的 Stage 2 原子微归因 + 双侧 Fisher 精确检验** 与 **Arch-B 的主动证伪器**，以 **Arch-C 的四类对比组配对、同分异因 2-Medoid 拆群、零自配对并排投屏与全班回扫** 作为面向教师课堂讲评的核心引擎。

---

## 七、 完整产物路径索引

- 核心引擎、升级与自检代码：
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\types.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\stage1Fingerprint.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\stage2Pairer.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\stage3MicroAnalyzer.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\stage4BackProjector.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\engine.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\contractAdapter.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\runEvalSuite.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\runRound2Upgrade.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\finalizeRound2.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\rebuildSubmissions.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\selfAudit.ts`
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\archC.test.ts`（`vitest` 2/2 passed）
- 实测提交目录（38 份 Zod v1.0.0 合规 `.submission.json` + 对应 `raw-engine/*.engine.json` 原始轨迹）：
  - **Round 2 升级版主提交（15 切片，`deepseek-v4.1-flash`）**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\outputs\full_ds_v2`
  - Round 1 主实验（15 切片，`deepseek-v4.1-flash`）：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\outputs\full_ds_v1`
  - 消融 A（4 切片，`ablation_no_contrastive_aggregate`）：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\outputs\ablation_no_contrastive_v1`
  - 消融 B（3 切片，`ablation_no_watershed_no_backproj`）：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\outputs\ablation_no_watershed_v1`
  - 跨模型对照（1 切片，`gpt-6.2-sol`）：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-c-contrast\outputs\full_v1`
- 独立盲评记分卡参考路径（由 `@eval-redteam` 生成）：
  - Round 1 主集（`gpt-6.2-sol`）：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-c-v1\batch-summary.json`
  - **Round 2 主集（统一严格异构裁判 `gemini-4-neon-high`）**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-c-v2-neon\batch-summary.json`
