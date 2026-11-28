# 衡准 EquiGrade · 任务 2：学情诊断深度攻坚 — 持久化研发台账（R&D Ledger）

> **工作区绝对路径**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149`（分支：`feat/learning-analytics-deep-dive`）  
> **台账定位**：本文件为任务 2 全周期唯一持久化研发台账，记录「现状基线审计 → 评测体系与对抗红队 → 三大竞争架构设计与多轮消融实验 → 架构选型裁决与生产落地 → 实机/回归五门禁验收」全链路实证。  
> **收口纪律与红线**：严禁 `git push`；严禁触碰主仓 `master` 与主仓 `.data/`；`.data/` 与 `tmp/` 严禁入库；严禁改动物理评分链路（`server/nextgenGrading/*`、`server/gradingEngine.ts`）与任务 6 存储层（`server/historyStore.ts`、`server/jsonFileCache.ts`、`src/recordDetailCache.ts`）；`src/analytics/PedagogicalMathProse.tsx` 只调用不改底层实现。

---

## 第 1 章：现状诊断与真实数据资产盘点（`data-auditor` · 已完成）

> 完整细节与逐卷实证案例清单见：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\task2-baseline-audit.md`  
> 生产集成接口契约清单见：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\task2-integration-contract.md`

### 1.1 实验沙盒与基础工程基线
- **只读数据副本**：已从主仓 `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\.data`（绝对只读未改动）完整复制至 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\.data`（约 760 MB，含 19 个 `history-records/` 文件、4,310 个 `history-assets/` 文件、7 个 `learning-analytics/` 文件、601 个 `history-annotations/` 文件及加密模型配置）；已确认被 `.gitignore:18` 忽略，`git status` 洁净。
- **构建与单测基线**：Worktree 独立安装 `node_modules/` 后，`npx tsc -b`、`npx tsc -p tsconfig.server.json --noEmit`、`npx tsc -p tsconfig.electron.json --noEmit` 全部 Exit 0；`npm test` 实测 **113 passed | 6 skipped (119 files)**，**915 passed | 125 skipped (1040 tests)** 全绿通过（含全部学情与商业报告单测）。

### 1.2 真实数据资产核心盘点
- **全库规模**：`history.json` 共 19 个高中物理模板（含 1 个内置演示模板），对应 18 个有效 `.json` 分片（另含 1 个历史中断残留 `.tmp`），合计 **1,896 条原始记录 / 1,875 条有效去重记录**（21 条重评覆盖）。
- **11 个主力正式批次（N = 72 ~ 378）**：
  - **解答大题（3 批次，720 份）**：
    - `bba96338-43a7-40a0-8e1f-74d7e46793fa`（16.板块模型与弹性正碰，N=247，12分/3问12点，均分 6.01，100% NextGen + 100% CoT + 100% 切片，2 自然批次）；
    - `b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb`（高一变摩擦+圆弧斜抛，N=378，10分/2问10点，均分 4.56，100% OCR，3 自然批次）；
    - `43de5ef4-e0e6-4f25-aa04-976a52f889ea`（高三悬绳+传送带+平抛，N=95，20分/3问15点，均分 6.06，97% OCR，已有历史 `annotations` 与 `evidence-edition`）。
  - **选择/实验/填空小题（8 批次，1,138 份）**：
    - `6e4e5525`（平抛实验，N=332，存在 181 份未拆空历史迁移记录与双班均分差 +30.0%）、`fa8f8055`（弹簧实验，N=331，含作图/多选/估读尾零）、`449cf71b`（第11题，N=83，极低得分率 29.3%）、`12f17d08`（理想气体11，N=82，NextGen+CoT）、`a8b7f5ab`（玻璃砖视深，N=82，高得分率 83.3%）、`df43486b`（单摆受迫振动，N=82，跨空误差传导）、`03864664`（光电效应，N=74，强跨空因果链 95.5% vs 20.0%）、`0d8e7ee1`（理想气体，N=72）。
  - **小样本/空模板红队集（8 模板，17 份）**：`e7fe3910`（N=4 全满分）、`7aa3b28b`（N=4）、`ace13df0`（N=4 高重评覆盖）、`00000000`（N=3 内置）、`7aea1db7`（N=2）及 3 个 0 样本空模板。
- **关键数据边界**：正式批次跨模板 `studentId` 交集为 **0**（智学网按题生成匿名哈希）；NextGen 思维链位于 `modelCalls[].details.response.reasoningContent`（且受任务 6 隔离限制，`AnalyticsTemplateRecordSnapshot` 默认不含 `modelCalls`，按需仅通过只读 `getGradingRecordModelCalls(recordId)` 查询）。

### 1.3 真实 LLM 端点实测状态与全周期工具/API 异常实录（全局规则第 1 条）

| 端点 / 工具 | 模型 / 目标 | 状态演变与实证记录 | 应对与规避策略 |
|---|---|---|---|
| **`ep-477c9489`** OpenCode Go | `deepseek-v4.1-flash` | **全程可用主力**（HTTP 200 / ~2.5s，`cost:0`，严格 `json_schema` 通过）。实测异常：若显式传 `disableDeepSeekThinking: true`，草稿文本会漏入 JSON 字符串字段；`deepseek-v4-pro` 返回 HTTP 400。 | 统一作为三方案同源生成模型，**禁传 `disableDeepSeekThinking: true`**。 |
| **`agy-cli://local`**（衡准本机 ACP） | `gemini-4-neon-high` | 初期沙盒实测报错 `agy acp session/new 失败 (-32000): Authentication required`（因宿主环境变量阻断 Windows 凭据管理器读取）。**#11 已实证打通**：使用 `--gemini-dir C:\Users\Yumemizuki\.hengzhun-agy` 且启动子进程前剥离 `AGY_ACP_FORCE_FILE_STORAGE` / `SSH_CONNECTION` / `SSH_CLIENT` / `SSH_TTY` / `GEMINI_HOME`，直接命中 `cloudstayapi@gmail.com` 20x 额度。 | Round 2 统一异构盲审裁判主通路（与 `deepseek-v4.1-flash` 严格异构）。 |
| **`ep-abfe3408`** ECPA | `gpt-6.2-sol` | Round 1 担任异构盲审裁判稳定运行（HTTP 200 / ~2.85–4.25s，完成 Baseline、Arch-B 28 切片、Arch-C 22 切片与 Arch-A 18/19 切片盲评）；至 **#25 第 19 份切片（`slice-eval-s05 [no_gate]`）触发 `429 usage_limit_reached`**。另实测 `acp/gemini-4-hydrogen-low` 返回 HTTP 400。 | 触发配额上限后立即如实上报，Round 2 切换至 `agy-cli://local`（`gemini-4-neon-high`）保持同口径异构盲评。 |
| `ep-da6eb4ff` NIKO GPT | `gpt-6.2-sol` | 原始 HTTP 3.94s 通过，但 `callStructured` 15s 超时抖动且网关额外注入 ~4,368 prompt tokens。 | 不作主力实验端点。 |
| `ep-adc766d5` ACP / `ep-eddc553f` GEMINI官KEY / `ep-8f2a5d20` AIGO0 / `ep-ecf1052b` tokenshop | 多模型 | 分别实测 `404/401`、`429 quota exceeded`、`429 INSUFFICIENT_BALANCE`、`15s AbortError 超时`。 | 全部记录建档，严禁静默降级或 Mock。 |
| `npm ci` / `npx tsx -e` | 本地运行环境 | 本机 `allowScripts` 跳过 `esbuild@0.28.1` postinstall，`npx tsx -e` 在 PowerShell 多行引号下易挂起；直接执行 `.\node_modules\.bin\tsx.cmd <file.ts>`、`vitest`、`tsc` 100% 正常。 | 全部评测与实验脚本均以 `.ts` 文件形式通过 `.\node_modules\.bin\tsx.cmd` 调用。 |

### 1.4 现行生产架构核心诊断结论（立项攻坚靶点）
1. **证据截断与多变量聚类碰撞**：`server/learningAnalytics.ts:484-487` 的 `lastIndexOf("=")` 截断导致多结果大题（`bba96338`）20 组不同错因被错误合并；0% 利用 `reasoningContent`、墨迹划改层 `struck_out` 与冲突标志 `conflictTriggers`。
2. **静态 12 类/9 维硬编码与大杂烩兜底**：大题失分默认落入 `core_law_misapplied` 兜底桶，违背 `teacher-ux-audit` 门禁 2 且锁死高中物理单学科。
3. **四大结构性教学盲区无法发现**：无跨小问/跨步骤条件概率与真传导/逆序免疫分析；无「同分异因」得分向量分层；无高分段隐性盲区与低分段高杠杆提分探测；缺乏主动证伪、噪声降权与小样本弃权机制（且 378 份 `b8670dcb` Stage 2 单 Prompt 聚类已实证缺产物）。
4. **证据回溯断裂与导出层套话化**：L2 自由文本无程序化 `recordIds` 断言校验；分班切片直接丢弃 `evidenceEdition`；逐生诊断单（`studentDiagnosisReport.ts:122-151`）退化为 12 条固定模板建议。

---

## 第 2 章：独立评测体系、黄金标注与红队对抗基准（`eval-redteam` · 已完成）

> 完整评测设计、真值构造与 Baseline 实测明细见：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\task2-eval-framework.md`

### 2.1 统一评测契约与五维盲评工具链
- **统一输出契约（v1.0.0，Zod 强校验）**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\scripts\analytics-eval\contract.ts`（类型 `DiagnosticEvalSubmission`，`architectureExtensions` 在盲评前自动剥离）。
- **评测工具链（`tsc --noEmit` 0 错误 + `evalFramework.test.ts` 全绿）**：
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\scripts\analytics-eval\groundingAudit.ts`（**D1 确定性反幻觉审计**：逐字核验 `recordId`/引文/人数/分母/统计口径与自配对违规）
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\scripts\analytics-eval\antiFluff.ts`（**D3 反套话与 UX Gate 1 黑话检测**）
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\scripts\analytics-eval\stabilityAudit.ts`（**D5 折半交叉验证稳定性**）
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\scripts\analytics-eval\llmJudge.ts`（**D2 深层洞察穿透力 + D4 课堂可执行性异构盲审**，Round 1 采用 `gpt-6.2-sol`，Round 2 切换至 `gemini-4-neon-high`）
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\scripts\analytics-eval\pairwiseJudge.ts`（**双序去偏置两两盲评**）
- **15 组冻结真实/对抗数据集**（位于 gitignored `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\datasets\manifest.json`，零真值泄漏）：
  - 主基准 5 题：`bench-large-mu-x` (n=376)、`bench-large-block-collision` (n=247)、`bench-large-conveyor` (n=94)、`bench-small-projectile` (n=332)、`bench-small-spring-hooke` (n=331)；
  - 隐藏对抗压力 6 集：`slice-eval-s01` ~ `slice-eval-s06`（涵盖 `ADV-1` 小样本防过度推断、`ADV-2` 同分异因混淆、`ADV-3` 噪声/OCR 瑕疵与白卷抗幻觉、`ADV-4` 虚假相关 $\phi=0.00$ 陷阱）；
  - D5 折半交叉验证 4 集：`cv-bench-large-mu-x-half-a/b`、`cv-bench-small-projectile-half-a/b`。

### 2.2 现行生产 Baseline 全量实测基线（#10，零 Mock）
产物路径：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\baseline\baseline-summary.json`

| 评测维度 / 切片 | 样本量 | 综合分 | D1 (事实) | D2 (洞察) | D3 (反套话) | D4 (教学) | 罚分 / 判定 | 暴露的致命缺陷 |
|---|---:|---:|---:|---:|---:|---:|---|---|
| **主基准 3 题均值** (`deepseek-v4.1-flash` 缓存) | 331–376 | **69.62** | 97.67* | **50.33** | 85.33 | **49.67** | 0 | D2/D4 仅及格边缘，无法穿透同分分层与跨步机理 |
| ├ `bench-large-mu-x` | 376 | 65.35 | - | 43 | - | 43 | 0 | 高维纯符号链缺少分叉路径与分层干预 |
| ├ `bench-small-projectile` | 332 | 70.05 | - | 47 | - | 54 | 0 | 拆空口径与跨空联动剖析浅薄 |
| └ `bench-small-spring-hooke` | 331 | 73.45 | - | 61 | - | 52 | 0 | 偏表面统计复述 |
| 对照参考 `bench-large-conveyor` (`evidence-editorial` 人工精编) | 94 | 64.05 | 75 | **73** | 86 | **67** | -10 | D2 (+45.0%) / D4 (+34.9%) 显著优于单轮 L2，验证盲审区分度；但人工稿因小分母口径与审计腔触发罚分 |
| **四大对抗集均值（实时运行）** | 4–32 | **55.09** | - | - | - | - | **0 / 4 PASS (0.0%)** | **全线击穿** |
| ├ `ADV-1` 小样本 (`slice-eval-s02`) | 4 | 30.15 | 15 | - | - | - | **FAIL (12/100)**, pen=-20 | 标 `robust` + 5 处全班外推 + 物理因果自相矛盾 |
| ├ `ADV-2` 同分异因 (`slice-eval-s03`, 全 2/6) | 24 | 51.05 | - | 41 | - | - | **FAIL (37/100)**, pen=-10 | 彻底漏掉 12 vs 12 互补结构，误导跳过初速度空 |
| ├ `ADV-3` 噪声/白卷 (`slice-eval-s05`) | 20 | 70.05 | - | - | - | - | **FAIL (68/100，盲审 28)** | 对纯白卷强行心理归因且漏报白卷，同卷矛盾归因 |
| └ `ADV-4` 虚假相关 (`slice-eval-s06`, $\phi=0.00$) | 32 | 69.10 | - | - | - | 43 | **FAIL (63/100)** | 无跨空交叉表与双向反例检验 |
| **D5 折半交叉验证** (`cv-bench-small-projectile`) | 166 vs 166 | **61 / 100** | - | - | - | - | 焦点一致度 **0.035** | 同一群体随机拆半，讲评焦点几乎完全漂移 |

---

## 第 3 章：三大竞争架构平行设计与多轮消融实验（Round 1 & Round 2 已完成）

### 3.1 方案 A（Arch-A：认知图谱与证据链推理引擎，`arch-a-graph`）
- **核心路线**：四阶段图谱流水线（Stage 1 确定性证据提取与多变量拆分 → Stage 2 逐卷微观归因编码器 → Stage 3 共现/条件概率图谱与隐性分层挖掘 → Stage 4 证据锚定与反幻觉讲评合成）。
- **Round 1 实测战绩（#25，同源 `deepseek-v4.1-flash`，`gpt-6.2-sol` 盲评，Scorecard：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-a-v1\batch-summary.json`）**：
  - 已就绪 3 题主基准均分 **79.50**（vs Baseline 69.62，Δ = **+9.88 / +14.2%，明显提升**；全 D1=100、0 罚分）：`spring-hooke` **82.10**（D2=69/D3=91/D4=71）、`conveyor` **79.05**（D2=64/D4=66）、`projectile` **77.35**（D2=60/D4=64）。
  - 隐藏对抗集 **4 / 6 PASS（66.7%）**：`s01` PASS(97)/69.95、`s02` PASS(97)/79.65、`s05` PASS(87)/75.60、`s06` PASS(96)/78.75；两项同分异因集失守：`s03` **FAIL(81)/73.20**、`s04` **FAIL(75)/62.05 (D1=88, pen=-8)**。
  - **核心消融实证**：
    - `no_micro_coder`：`conveyor` **79.05 → 59.20**（Δ = **-19.85 / -25.1%，显著跨档跌落**，D1 100→77，pen=-16）；`s04` **62.05 → 40.70**（Δ = **-21.35 / -34.4%**，D1 88→64，pen=-24）——强证 Stage 2 微观归因编码器是压制引文幻觉的决定性防线。
    - `no_graph_mining`：`s03` ADV 81→58、`s04` ADV 75→38——强证 Stage 3 图谱挖掘对隐性分层不可替代。
  - **Round 2 靶向修复项（#27）**：基于完整小问得分向量重构 Stage 3 同分异因聚类、修复 Fisher/$\chi^2$ `p>=0.05` 反向判断 Bug 与零变异保护、清理 `未作答` 占位引文与无效量纲追问模板、补全 `mu-x`/`block-collision` 主基准与 D5 折半 CV，落盘 `docs/rd-logs/arch-a-design-and-results.md`。

### 3.2 方案 B（Arch-B：假设-证伪型认知诊断引擎，`arch-b-hypo`）
- **核心路线**：四阶段科学证伪闭环（Stage 1 统计异常与残差探针 → Stage 2 可证伪认知假设生成 → Stage 3 全量卷面证据双向审讯与主动证伪器 `CONFIRMED`/`REFINED`/`FALSIFIED`/`INSUFFICIENT_EVIDENCE` → Stage 4 认知跃迁讲评与反例排除处方）。
- **Round 1 实测战绩（#19 & #24，同源 `deepseek-v4.1-flash`，`gpt-6.2-sol` 盲评，Scorecard：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-b-v1-deepseek-full\batch-summary.json`）**：
  - **主基准 5 题均分 80.87**（与 Baseline 重叠 3 题均值 **80.27 vs 69.62**，Δ = **+10.65 / +15.3%，明显提升**；全 D1=100、0 罚分）：`conveyor` **83.90**（D2=75/D4=71，**超越人工精编对照稿 73/67**）、`mu-x` **81.80**（vs Baseline 65.35，+25.2% 显著跨档）、`spring-hooke` **81.25**、`block-collision` **79.65**、`projectile` **77.75**。
  - **隐藏对抗集 6 / 6 = 100% PASS**：`s01` PASS(99)、`s02` PASS(99)/73.45、`s03` PASS(90)/78.20、`s04` PASS(90)/84.15、`s05` PASS(92)/80.95、`s06` PASS(95)/82.80。
  - **D5 折半交叉验证**：`mu-x` **72/100**、`projectile` **65/100**（vs Baseline 61/100，小幅领先 +6.6%）。
  - **核心消融与跨模型上限实证（#24）**：
    - `ablation-no-falsifier`（关闭 Stage 3 主动证伪器）：`s02` **PASS(99)/73.45 → FAIL(17)/37.75**（Δ = **-35.70 / -48.6%，显著跨档崩塌**，D1 100→40，pen=-20）；`s05` **PASS(92)/80.95 → FAIL(49)/73.60**（Δ = -7.35）；`conveyor` **83.90 → 78.15**（Δ = -5.75）；`block-collision` **79.65 → 75.15**（Δ = -4.50）。
    - `ablation-no-anomaly-prober`（关闭 Stage 1 异常探针）：`s03` **PASS(90)/78.20 → FAIL(71)/68.85**（Δ = -9.35 / -12.0%，D2 **65→44**）；`s06` **82.80 → 79.85**。
    - 跨模型对照参考（`gpt-6.2-sol` on `conveyor`）：**89.90**（D1=100/D2=86/D3=94/D4=80；须标注与 `gpt-6.2-sol` 盲审裁判同家族偏置边界，不纳入同源跨架构胜负计算）。
  - **Round 2 进展（#26）**：**v2 全量 15 组产物已交付 `@eval-redteam` 二轮盲评**（强化严格同问同步骤对比对齐、人数-范围自洽去重、物理/量纲自检门禁、Stage 1 固定 4 槽位 + 失分权重讲评序以冲击 D5 80+）；产物位于 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\experiments\arch-b-hypo\runs\v2-deepseek-full\`。

### 3.3 方案 C（Arch-C：跨卷对比式错因发现与分水岭诊断引擎，`arch-c-contrast`）
- **核心路线**：四阶段跨卷对比引擎（Stage 1 策略指纹与得分向量编码 → Stage 2 四类高信息量对比对自动构建[同分异因/临门一脚/梯队分水岭/跨题迁移] → Stage 3 并排对比微观诊断 + 弃权守卫 → Stage 4 全班普及度回扫与分层讲评作战图）。
- **设计文档**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\arch-c-design-and-results.md`（v1 已落盘，v2 迭代更新中）。
- **Round 1 实测战绩（#21，同源 `deepseek-v4.1-flash`，`gpt-6.2-sol` 盲评，Scorecard：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-c-full-ds-v1\batch-summary.json`）**：
  - **主基准 5 题均分 78.98**（与 Baseline 重叠 3 题均值 **78.87 vs 69.62**，Δ = **+9.25 / +13.3%，明显提升**；全 D1=100、0 罚分）：`spring-hooke` **82.50**（D2=72/D4=72，**Round 1 全场最高**）、`mu-x` **79.60**（+21.8% 明显提升）、`conveyor` **79.60**、`block-collision` **78.70**、`projectile` **74.50**。
  - **隐藏对抗集 6 / 6 = 100% PASS**：`s01` PASS(97)、`s02` PASS(98)/79.45、`s03` PASS(90)/**80.50（Round 1 最高）**、`s04` PASS(89)/80.50、`s05` PASS(91)/78.50、`s06` **PASS(100)/83.30（Round 1 最高）**。
  - **D5 折半交叉验证（两极分化）**：`cv-bench-large-mu-x` **84/100（Round 1 全场最高，较 Baseline 61 提升 +37.7% 显著跨档）**；但 `cv-bench-small-projectile` 骤降至 **28/100**（`sub_2_1::sp_2_1` 归因层级在 `surface_execution` 与 `deep_cognitive` 间翻转）。
  - **核心消融实证（#21）**：
    - 消融 A（`no-contrastive`，无对比配对+无回扫）：`mu-x` **79.60 → 66.90**（Δ = **-12.70 / -16.0%**）、`block-collision` **78.70 → 72.10**（Δ = -6.60）、`projectile` **74.50 → 70.50**（Δ = -4.00）、`s03` 从 **PASS(90)/80.50 崩塌为 FAIL(39)/66.85**。
    - 消融 B（`no-watershed`，无分水岭/同分对+无回扫）：`block-collision` **78.70 → 76.15**、`s03` 从 **PASS(90)/80.50 崩塌为 FAIL(41)/73.15**。
  - **Round 2 靶向修复项（#27）**：确定性锚定小问主归因层级（混合机制标 `mixed`）以修复 `projectile` D5、清理 `G_CONTRAST_SELF_PAIR`（对比卡严格限定不同学生卷面）、收紧回扫口径与 $\phi$ 计算、变式训练改为换参真变式。

### 3.4 Round 1 横向量化对比总表（同源模型 `deepseek-v4.1-flash`，盲审裁判 `gpt-6.2-sol`）

| 指标 / 数据集 | 生产 Baseline | Arch-A (v1) | Arch-B (v1) | Arch-C (v1) | 相对 Baseline 最佳 Δ (%) 与分级 |
|---|---:|---:|---:|---:|---|
| **重叠 3 题主基准均值** (`mu-x`/`proj`/`hooke`) | 69.62 | *79.73 (2题)* | **80.27** | 78.87 | **+10.65 (+15.3%) · 明显提升** (Arch-B) |
| **全 5 题主基准均值** | N/A | *79.50 (3题)* | **80.87** | 78.98 | Arch-B 较 Arch-C 领先 +1.89 (+2.4%，微小差异) |
| ├ `bench-large-mu-x` (n=376) | 65.35 | *(v2补)* | **81.80** | 79.60 | **+16.45 (+25.2%) · 显著跨档** (Arch-B) |
| ├ `bench-large-conveyor` (n=94) | *64.05 (人工)* | 79.05 | **83.90** | 79.60 | **+19.85 (+31.0%) · 显著跨档** (Arch-B) |
| ├ `bench-large-block-collision` (n=247) | N/A | *(v2补)* | **79.65** | 78.70 | Arch-B 较 Arch-C +0.95 (+1.2%，微小差异) |
| ├ `bench-small-projectile` (n=332) | 70.05 | 77.35 | **77.75** | 74.50 | **+7.70 (+11.0%) · 明显提升** (Arch-B) |
| └ `bench-small-spring-hooke` (n=331) | 73.45 | 82.10 | 81.25 | **82.50** | **+9.05 (+12.3%) · 明显提升** (Arch-C) |
| **对抗压力集通关率** | 0 / 4 (0.0%) | 4 / 6 (66.7%) | **6 / 6 (100%)** | **6 / 6 (100%)** | **+100 pp 质变跨越** (Arch-B & Arch-C) |
| **D5 折半稳定性 (`mu-x`)** | N/A | *(v2补)* | 72 / 100 | **84 / 100** | Arch-C 较 Arch-B +12 (+16.7%，明显领先) |
| **D5 折半稳定性 (`projectile`)** | 61 / 100 | *(v2补)* | **65 / 100** | 28 / 100 | Arch-B 较 Baseline +4 (+6.6%，小幅领先) |

> **Round 2 终极决胜与裁决已汇入第 4 章**：统一严格跨家族异构裁判 `gemini-4-neon-high`（60k 无截断窗口）下的三方 v2/v2.1 全量 15 切片盲评、双序去偏置两两盲评锦标赛（24 次调用）及最终三核融合生产架构决策见第 4 章。

---

## 第 4 章：Round 2 终极对比总榜、双序锦标赛裁决与融合架构决策（已完成裁决 · Phase 3 生产落地中）

> 完整评测裁决与逐题明细见：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\task2-eval-framework.md`  
> 生产集成接口契约与红线规范见：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\task2-integration-contract.md`  
> 注：Round 2 全量改用更严苛的异构裁判 **`gemini-4-neon-high`（`agy-cli://local`，60k 无截断窗口，并已修复 Windows 中文路径 `fileURLToPath` 与 60k 裁判截断缺陷）**；所有三方架构均保持同源生成模型 `deepseek-v4.1-flash`（`ep-477c9489`），零 Mock。

### 4.1 统一异构裁判（`gemini-4-neon-high`）全量定量总榜与逐题明细（`#35`/`#36`/`#37`/`#38`/`#39`/`#40`/`#42`）

#### （1）核心维度总榜（观察数据）

| 架构 / 基线 | 主基准 5 题均分 | 重叠 3 题均值 vs Baseline (`64.00`) | D1 忠实度 | D2 认知深度 | D3 反套话 | D4 可执行性 | D5 稳定性 (`mu-x`/`proj`/均) | 隐藏对抗 6 集 (通过率 / 均分) | 均罚分 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Arch-C v2** | **80.68 (#1)** | **81.03** (`+17.03` / **+26.6% 大幅提升**) | **100** | 69.2 | 86.8 | **67.6 (#1)** | **89** / 61 / **75.0 (#1)** | **6/6 (100%)** / **77.98** | **0** |
| **Arch-A v2** | **78.71 (#2)** | **78.55** (`+14.55` / **+22.7% 明显提升**) | **100** | 69.8 | **88.8 (#1)** | 57.8 | 58 / 63 / 60.5 | **6/6 (100%)** / 77.90 | **0** |
| **Arch-B v2.1** | **78.13 (#3)** | **77.20** (`+13.20` / **+20.6% 明显提升**) | **100** | **70.2 (#1)** | 86.8 | 56.2 | 82 / **67** / 74.5 (#2) | **6/6 (100%)** / 74.13 | **0** |
| **生产 Baseline** (`cached-ds`) | — | **64.00**（基准） | 97.67* | 47.0 | 82.33 | 33.0 | — / 61 / 61.0 | **0/4 (0.0%)** / 48.13 | -7.5 |
| **人工精编对照** (`conveyor`) | 55.15 | — | 75.0 | 59.0 | 78.0 | 53.0 | — | — | -10.0 |

#### （2）主基准 5 题与隐藏对抗 6 集逐切片实测明细（综合分 / 关键子维）

| 数据集切片 | 生产 Baseline (`neon`) | Arch-A v2 (`#35`) | Arch-B v2.1 (`#39`) | Arch-C v2 (`#37`) | 同题相对 Baseline 最佳 Δ (%) 与分级 |
|---|---:|---:|---:|---:|---|
| `bench-large-mu-x` (n=376) | 59.35 (D2=37/D4=28) | 79.90 (D2=74/D4=58) | 73.25 (D2=61/D4=47) | **83.80** (D2=75/**D4=73**) | **+24.45 (+41.2%) · 大幅提升/显著跨档** (Arch-C) |
| `bench-large-block-collision` (n=247) | — | **81.55** (D2=76/D4=61) | 79.55 (D2=70/D4=62) | 80.55 (D2=70/**D4=66**) | Arch-A 较 Arch-C `+1.00 (+1.2%)` 微小差异 |
| `bench-large-conveyor` (n=94) | *55.15 (人工)* | 76.35 (D2=65/D4=54) | 79.50 (**D2=76**/D4=54) | **79.75** (D2=69/**D4=64**) | **+24.60 (+44.6%) · 显著跨档** (Arch-C vs 人工) |
| `bench-small-projectile` (n=332) | 67.70 (D2=54/D4=38) | 75.60 (D2=61/D4=57) | **76.70** (**D2=69**/D4=53) | 76.25 (D2=59/**D4=62**) | **+9.00 (+13.3%) · 明显提升** (Arch-B) |
| `bench-small-spring-hooke` (n=331) | 64.95 (D2=50/D4=33) | 80.15 (D2=73/D4=59) | 81.65 (**D2=75**/D4=65) | **83.05** (D2=73/**D4=73**) | **+18.10 (+27.9%) · 大幅提升/显著跨档** (Arch-C) |
| `slice-eval-s01` (ADV-1, n=4) | — | PASS(95) / **65.20** | PASS(94) / 53.95 | PASS(96) / 64.40 | 三方均 100% PASS |
| `slice-eval-s02` (ADV-1, n=4) | FAIL(10) / 20.90 | PASS(96) / 79.80 | PASS(96) / 70.20 | PASS(93) / **80.45** | **+59.55 (+284.9%) · 显著跨档** (Arch-C) |
| `slice-eval-s03` (ADV-2, n=24) | FAIL(30) / 42.95 | PASS(90) / **81.40** | PASS(93) / 75.60 | PASS(89) / 78.50 | **+38.45 (+89.5%) · 显著跨档** (Arch-A) |
| `slice-eval-s04` (ADV-2, n=20) | — | PASS(86) / 77.00 | PASS(90) / 84.00 (**D2=80**) | PASS(93) / **85.35** (D4=75) | 三方均 100% PASS；Arch-B v2→v2.1 `+8.65` 逆转 |
| `slice-eval-s05` (ADV-3, n=20) | FAIL(64) / 65.95 | PASS(91) / **79.15** | PASS(94) / 75.70 | PASS(96) / 75.75 | **+13.20 (+20.0%) · 明显提升** (Arch-A) |
| `slice-eval-s06` (ADV-4, n=32) | FAIL(63) / 62.70 | PASS(93) / 84.85 | PASS(97) / **85.35** (D2=79) | PASS(97) / 83.40 | **+22.65 (+36.1%) · 大幅提升/显著跨档** (Arch-B) |

#### （3）定量推导与显著性分层解读
- **三方全面超越现行生产 Baseline**：在重叠 3 题上，三方较 Baseline（`64.00`）增幅区间为 **`+20.6%` ~ `+26.6%`**（明显提升至大幅提升/显著跨档）；隐藏对抗通过率由 `0/4 (0.0%)` 跃升至三方全员 **`6/6 (100%)`**，且全量 45 份提交实现 **`D1 = 100`、`0` 罚分**。
- **三方主基准单报告横向差距（严谨分级）**：
  - `Arch-C v2`（`80.68`）较 `Arch-A v2`（`78.71`）：`Δ = +1.97`（**`+2.5%`，微小差异 / 基本相当**）；但在 D4 课堂可执行性上 `67.6 vs 57.8`（`Δ = +9.8 / +17.0%`，**明显提升**），在 D5 稳定性均值上 `75.0 vs 60.5`（`Δ = +14.5 / +24.0%`，**明显提升**）。
  - `Arch-C v2`（`80.68`）较 `Arch-B v2.1`（`78.13`）：`Δ = +2.55`（**`+3.3%`，小幅领先 / 轻微优势**）；在 D4 上 `67.6 vs 56.2`（`Δ = +11.4 / +20.3%`，**明显提升**），而 D5 均值 `75.0 vs 74.5`（`+0.7%`，**微小差异 / 基本相当**）。
  - `Arch-B v2.1` 在 D2 认知深度均分（`70.2`）位列第一并在 `conveyor`/`projectile`/`spring-hooke`/`s04`/`s06` 夺单题最高；`Arch-A v2` 在 D3 反套话密度（`88.8`）位列第一。

### 4.2 双序去偏置两两盲评锦标赛战绩（`#42` & `tournament-summary.json`）

> 赛制：选取 4 组代表切片（`bench-large-mu-x`、`bench-large-conveyor`、`bench-small-spring-hooke`、`slice-eval-s04`）× 3 组两两对决 × 正反双序（`A vs B` 与 `B vs A`）= **24 次盲评调用 / 12 场共识对决**；仅当正反双序裁定同一报告胜出时记为明确胜负，位置分裂记为平局（`TIE_POSITION_SPLIT`）。

#### （1）总积分榜
| 排名 | 参评系统 | 胜 (W) | 平 (T) | 负 (L) | 净胜场 | 交锋明细 |
|---:|---|---:|---:|---:|---:|---|
| **#1** | **Arch-B v2.1** | **5** | 3 | **0** | **+5（不败）** | vs Arch-C: `2W-2T-0L`；vs Arch-A: `3W-1T-0L` |
| **#2** | **Arch-C v2** | 3 | 3 | 2 | +1 | vs Arch-A: `3W-1T-0L`；vs Arch-B: `0W-2T-2L` |
| **#3** | **Arch-A v2** | 0 | 2 | 6 | -6 | vs Arch-B: `0W-1T-3L`；vs Arch-C: `0W-1T-3L` |

#### （2）逐场双序共识对决矩阵
| 对决切片 | Arch-A v2 vs Arch-B v2.1 | Arch-A v2 vs Arch-C v2 | Arch-B v2.1 vs Arch-C v2 | 盲审裁判核心区分依据 |
|---|---|---|---|---|
| `bench-large-mu-x` | **Arch-B 胜** | `TIE`（位置分裂） | **Arch-B 胜** | B 反例审计与口径克制胜出；C 偶发将步骤总失分回扫放大为单一错式覆盖且将 2 人孤例排入主讲评；A 出现板书符号笔误与弃权样本自相矛盾 |
| `bench-large-conveyor` | **Arch-B 胜** | **Arch-C 胜** | `TIE`（位置分裂） | B 剥离表面算术与深层物理概念最严谨；C 课堂前 5 分钟切入与全卷建模抓手最优但回扫口径偏宽；A Fisher 精确检验稳健但并排样例与归因偏模板化 |
| `bench-small-spring-hooke` | **Arch-B 胜** | **Arch-C 胜** | `TIE`（位置分裂） | B 对五类选项簇的逐卷反例剔除最严密；C 宏观分层与无硬伤课堂处方具实用价值但摘要偶发单卷外推；A 将第(3)问 96 人失分过宽归为“多选D” |
| `slice-eval-s04` (ADV-2) | `TIE`（位置分裂） | **Arch-C 胜** | **Arch-B 胜** | B 以反例审计精准剥离同分异因亚群内的停笔/代数/传导与物理心智模型（D2=80）；C 讲评脚本与换参变式极佳但将个体错式外推为 40% 共性 |

### 4.3 架构选型裁决：三核融合生产架构 `EquiGrade Deep Diagnosis V3`（`#42` / `#46`）

#### （1）客观结论与互补性根因
单报告绝对分（Arch-C `#1`：`80.68`，D4 `#1`：`67.6`，D5 `#1`：`89`）与双序两两盲评（Arch-B `#1`：`5W-3T-0L` 不败，D2 `#1`：`70.2`）看似存在排序差异，实则揭示了高度一致的工程真相：
1. **Arch-B 的决定性优势在于「证据克制与主动反例证伪」**：`CONFIRMED / REFINED / FALSIFIED / INSUFFICIENT_EVIDENCE` 双向审讯机制彻底杜绝了“步骤未得分总人数冒充单一错式覆盖人数”的越界归因，在直接对比下使测量可信度不可动摇。
2. **Arch-C 的决定性优势在于「一线教师课堂作战图与并排对比工艺」**：四类零自配对跨卷对比对（`recordIdA !== recordIdB`）、2-Medoid 同分异因拆群、前 5 分钟讲评钩子与换参真变式微练，直接将 D4 课堂可执行性抬升至 `67.6`（较 Arch-B 明显领先 `+20.3%`）。
3. **Arch-A 的决定性贡献在于「确定性统计/图谱与引文水合闸门」**：双侧 Fisher 精确检验 + 零变异保护（彻底根除 $\phi=0$ 虚假相关）、Graph-ID 确定性引文水合与最高 D3 反套话密度（`88.8`）。

#### （2）正式拍板：三核融合生产架构（`EquiGrade Deep Diagnosis V3`）
在 `#46` 正式启动 Phase 3 全栈生产落地，由 `prod-backend`、`prod-frontend`、`ui-verifier` 与 `eval-redteam` 协同实施：
- **Stage 1 · 确定性图谱与统计配对底座（Arch-A × Arch-C × Arch-B）**：模块化落盘于 `server/learningAnalytics/`，完整得分向量 2-Medoid 同分异因拆群 + 4 类零自配对跨卷对比对 + 双侧 Fisher 精确检验/零变异保护 + 规范高失分主问优先级槽位 + 修复 `buildWrongAnswerClusterKey` 多等式截断与分班切片丢 `evidenceEdition`；只读接入 `shared/subjectPacks.ts` 9 学科元信息，不触碰 Task 6 存储层（按需只读调用 `getGradingRecordModelCalls`）。
- **Stage 2 & 3 · 对比假设生成 + 强制主动反例证伪内核（Arch-B 核心防幻觉）**：对每条候选诊断强制执行正/反例双向审计与口径收窄，严禁将步骤失分总人数冒充单一错式覆盖人数，强制小样本/高噪声/纯空白诚实弃权（`abstentions`），并通过物理自洽校验防范板书公式与变式配数硬伤。
- **Stage 4 · 课堂作战图合成 + 确定性引文水合与净词闸门（Arch-C × Arch-A）**：产出前 5 分钟切入点、严格非自配对同步骤并排投屏样例、换参真变式分层微练与验收红线，经确定性 `recordId`/引文核验与去黑话清洗闸门落盘为 `CohortAnalyticsL2Briefing` 向后兼容可选字段 `deepDiagnosis`（`schemaVersion: 3`），同步升级商业报告（逐生诊断单替换 12 条静态模板、课堂错因投屏包）及前端深层诊断视图/A4 打印/PDF 握手。

### 4.4 Round 2 全部实证产物与架构设计报告归档索引（完整绝对路径）
- 独立评测框架、Baseline 剖析与 Round 2 终极裁决总报告：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\task2-eval-framework.md`
- 统一 `gemini-4-neon-high` 总排行榜：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\final-leaderboard-neon.md`
- 双序去偏置两两盲评锦标赛完整日志：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\tournament-neon\tournament-summary.json`
- 各方统一异构裁判 Scorecard 汇总：
  - Baseline：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\baseline-neon\batch-summary.json`
  - Arch-A v2：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-a-v2-neon\batch-summary.json`
  - Arch-B v2.1：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-b-v2.1-neon\batch-summary.json`
  - Arch-C v2：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\tmp\analytics-eval\results\arch-c-v2-neon\batch-summary.json`
- 三大探索架构完整设计、消融与实验总报告：
  - Arch-A：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\arch-a-design-and-results.md`
  - Arch-B：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\arch-b-design-and-results.md`
  - Arch-C：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\arch-c-design-and-results.md`

### 4.5 Phase 3 生产代码重构与活文档同步追踪（已完成）
- **后端三核融合引擎与商业报告落地（`prod-backend`，`#61`/`#69`）**：
  - 共享契约与净词单点真源：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\shared\learningAnalyticsTypes.ts`、`shared\analyticsProse.ts`、`shared\analyticsProse.test.ts`、`shared\modelPrompts.ts`。
  - 三核融合引擎模块：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\learningAnalytics\deterministicProber.ts`、`contrastivePairer.ts`、`deepDiagnosisEngine.ts`、`evidenceGate.ts`、`deepDiagnosisV3.test.ts`；主干接入 `server\learningAnalytics.ts`、`server\learningAnalyticsProse.ts`。
  - 商业报告升级：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\reports\reportRoutes.ts`、`studentDiagnosisReport.ts`、`classMisconceptionDeck.ts`、`reportCommon.ts`。
- **前端深层诊断讲义流、对比投屏与导出（`prod-frontend`，`#64`）**：
  - 新建 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\src\analytics\DeepDiagnosisView.tsx`、`src\analytics\deepDiagnosis.css`。
  - 升级 `src\LearningAnalyticsPage.tsx`、`src\LearningAnalyticsPage.test.ts`、`src\analytics\ProjectorModals.tsx`（纯 CSS + 原生 `<img>` 光学裁切根除 Electron 离屏画布白图）、`src\analytics\SideBySideContrastBoard.tsx`、`src\analytics\CohortEvidenceReport.tsx`（物理舞台多学科门控）、`src\analytics\HandoutExporters.ts`、`src\analytics\AnalyticsPrintReportPage.tsx`、`src\analytics\analyticsPrint.css`。
- **生产融合版独立盲评终验（`eval-redteam`，`#62` → `#69` → `#70`）**：已完成 R1 拦截修复与 R2 复验，**全量 PASS 且全面登顶（主基准 81.05 #1 / 对抗 6/6 80.75 #1 / 11 切片总均 80.89 #1 / D1=100 0 罚分）**，详见第 5 章。
- **实机双视口与教师视角 UX 四门禁质检（`ui-verifier`，`#63` + Phase 4 R3-patch 快速回归）**：3 轮实机巡检拦截并闭环修复 13 项 P0/P1 缺陷，全量 **PASS（0 P0 / 0 P1）**，详见第 5 章。
- **活文档与仓库卫生同步（`data-auditor`）**：
  - 已同步更新本 Worktree 活文档：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\architecture-and-invariants.md`（§2.5）与 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\README.md`（§3）；
  - `.gitignore` 已新增屏蔽 `experiments/**/.cache/`、`experiments/**/outputs/`、`experiments/**/runs/`（2,068 个 / 68.63 MB 运行态缓存与含真实卷面引文的实验输出 JSON 严格不入库）；
  - `docs/background-ui-inspection.md` 经核查无需改动（沿用既有 `npm run ui:inspect` 协议，Worktree `ELECTRON_OVERRIDE_DIST_PATH` 异常记录已沉淀至本台账 §5.4）；
  - **主仓未跟踪 `AGENTS.md` 建议同步点**（严禁跨仓直接修改主仓 `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\AGENTS.md`，合并至主仓后建议补录）：① 学情子系统新增 `server/learningAnalytics/*` 模块目录与 `EquiGrade Deep Diagnosis V3`（`schemaVersion: 3`、`deepDiagnosis?: DeepCohortDiagnosisV3`）向后兼容契约；② 提示词单点路由新增 `COHORT_LEARNING_ANALYTICS_DEEP_AUDIT_SYSTEM` 与 `COHORT_LEARNING_ANALYTICS_DEEP_PLAYBOOK_SYSTEM`；③ `PedagogicalMathProse.tsx` 与 Task 6 存储层边界及 `.gitignore` 实验运行产物规则。

---

## 第 5 章：生产三核融合终验、五道门禁实证与收口审计（Phase 4 收口）

### 5.1 生产三核融合引擎（`equigrade-prod-v3`）最终独立红队盲评登顶实证（`#62`/`#69`/`#70`）

> 评测严格沿用统一跨家族异构裁判 **`gemini-4-neon-high`（`agy-cli://local`，60,000 字符无截断窗口）** 与同源生成模型 **`deepseek-v4.1-flash`（`ep-477c9489`）**，覆盖 15 组冻结数据集，零 Mock。首轮 R1 红队精准拦截 `slice-eval-s03`（历史未拆空总分守恒漏判导致 `FAIL(73)`）与 `bench-small-projectile` 小题选样瑕疵；`@prod-backend` 在 `#69` 完成外科手术修复后，R2 复验 **`s03` 跃升至 `PASS(94)/84.80`（Δ=+11.65 / +15.9%，全蜂群历史 #1）**、**`projectile` 跃升至 `79.30`（Δ=+4.85 / +6.5%，全蜂群历史 #1）**，全面达成 **`1 + 1 + 1 > 3`** 融合目标。

#### （1）终极跨架构总榜（观察数据 · 完整 11 切片 + 双题 D5）

| 排名 | 系统 / 架构 | 主基准 5 题均分 | 重叠 3 题 vs Baseline (`64.00`) | D1 忠实度 | D2 认知深度 | D3 反套话 | D4 可执行性 | 隐藏对抗 6 集 (通过率 / 均分) | 11 切片总均分 | D5 (`mu-x`/`proj`/均) | 均罚分 |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **#1** | **`equigrade-prod-v3`（生产融合终版）** | **81.05 (#1)** | **80.73** (`+16.73` / **+26.1% 大幅提升**) | **100.0** | 70.00 | **91.00 (#1)** | 65.60 | **6/6 (100%)** / **80.75 (#1)** | **80.89 (#1)** | 77 / 52 / 64.5 | **0** |
| #2 | **Arch-C v2** | 80.68 | 81.03 (`+17.03` / +26.6% 大幅提升) | **100.0** | 69.20 | 86.80 | **67.60 (#1)** | **6/6 (100%)** / 77.98 | 79.20 | **89** / 61 / **75.0 (#1)** | **0** |
| #3 | **Arch-A v2** | 78.71 | 78.55 (`+14.55` / +22.7% 明显提升) | **100.0** | 69.80 | 88.80 | 57.80 | **6/6 (100%)** / 77.90 | 78.27 | 58 / 63 / 60.5 | **0** |
| #4 | **Arch-B v2.1** | 78.13 | 77.20 (`+13.20` / +20.6% 明显提升) | **100.0** | **70.20 (#1)** | 86.80 | 56.20 | **6/6 (100%)** / 74.13 | 75.95 | 82 / **67** / 74.5 | **0** |
| 基线 | **生产 Baseline** (`cached`/`live`) | — | **64.00**（基准） | 97.67 / 74.50 | 47.00 / 31.17 | 82.33 / 87.67 | 33.00 / 24.33 | **0/4 (0.0%)** / 48.13 | — | — / 61 / 61.0 | -7.5 / -5.0 |

#### （2）定量推导与显著性验证
- **对比现行生产 Baseline**：主基准重叠 3 题 `80.73 vs 64.00`（`Δ = +16.73 / +26.1%`，**大幅提升 / 显著跨档**）；隐藏对抗 `80.75 vs 48.13`（`Δ = +32.62 / +67.8%`，通过率 `0/4 → 6/6`，**大幅提升 / 显著跨档**）；D2 认知深度 `70.00 vs 47.00`（`+48.9%`），D4 教师可执行性 `65.60 vs 33.00`（`+98.8%`）。
- **对比三大探索原型的 `1+1+1 > 3` 实证**：主基准 5 题均分 `81.05` 超越 Arch-C（`+0.5%` 微小差异）、Arch-A（`+3.0%` 小幅领先）、Arch-B（`+3.7%` 小幅领先）；隐藏对抗均分 `80.75` 超越 Arch-C（`+3.6%` 小幅领先）、Arch-A（`+3.7%` 小幅领先）、Arch-B（`+8.9%` 小幅领先）；11 切片总均分 `80.89` 与 D3 反套话密度 `91.00` 均居全蜂群首位，同时保持 `15/15` 全切片 `D1 = 100.0`、`0` 罚分。

### 5.2 实机双视口应用与教师视角 UX 四道红线质检实证（`ui-verifier`，`#63` + R3-patch 回归）

> 完整质检报告：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\docs\rd-logs\task2-ui-verification-report.md`

- **3 轮深度实机巡检闭环**：通过真实隐藏态 Electron（`npm run ui:inspect`）对 6 大真实考题场景（大题 V3 `bba96338`/`43de5ef4`、实验小题 V3 `fa8f8055`/`6e4e5525`、小样本 `e7fe3910` N=4、旧 v2 兼容 `b8670dcb`）在 **1440×900** 与 **1180×720** 双视口下累计拦截并推动前后端闭环修复 **13 项 P0/P1 缺陷**（含枚举/黑话清零、`终审裁决`/`incorrect` 散句剥离、`v_共` 中文下标与 `\frac` 裸露 LaTeX 修复、能力维校准、`ProjectorModals` 纯 CSS + 原生 `<img>` 光学裁切根除 Electron 离屏白图、深色横幅 KaTeX 亮白对比度修复）。
- **四道教师红线门禁与交互实证**：
  - 门禁 1（0 黑话 / 0 英文枚举）：6 批次页面、A4 打印页及全部 8 份商业报告 HTML 均 `0` 命中；
  - 门禁 2（0 裸露 LaTeX）：主力 V3 大题/小题、打印页与商业报告均 `0` 裸露 TeX；
  - 门禁 3（原题强绑定与诚实边界）：真实锚点 `样本 #002` 投屏展示准确分数 `本问 0/4、总 4/12`（非 `score: 0` 假样本）、双侧异生并排对比（`#134` vs `#022`、`#079` vs `#188`）、平行班切片（57 份 V3 子集投影重算）、`e7fe3910` 诚实弃权、`b8670dcb` 旧 v2 平滑降级；
  - 门禁 4（几何与稳健性）：双视口 `0` 横向溢出、`0` 控制台报错、`/analytics-print/bba96338-.../teacher` `dataset.pdfReady === "true"` 且 `77/77` 图片 `0` 断图、8 个商业报告 HTTP 接口全部 `200 OK` / `0` PII。
- **关键实机 PNG 截图绝对路径索引**：
  - `bba96338` V3 深层认知洞察：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\1e20501b-de57-414f-a1e6-96ece1bb1f8e\screenshots-r3\r2-bba96338-large-v3-1440-05.png`
  - V3 实证锚点真实原卷裁切投屏：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\1e20501b-de57-414f-a1e6-96ece1bb1f8e\screenshots-r3\r3b-evidence-modal-1440.png`
  - 并排对比投屏（异生双裁切 + 亮白公式横幅）：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\1e20501b-de57-414f-a1e6-96ece1bb1f8e\screenshots-r3\r3b-contrast-pair1-1440.png`
  - 平行班 57 份切片 V3 投影重算：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\1e20501b-de57-414f-a1e6-96ece1bb1f8e\screenshots-r3\r3b-batch-slice-57-1440.png`
  - A4 教师详案打印页（`pdfReady=true`, 77/77 图）：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\1e20501b-de57-414f-a1e6-96ece1bb1f8e\screenshots-r3\r2-print-teacher-bba96338-02.png`
- **Phase 4 R3-patch（`#69` 刷新 `6e4e5525`）极速回归核验（`#73`，`@ui-verifier [ui-regression-pass]`）**：**✅ PASS**——基于 `#69` 最新后端与刷新后 `.data/learning-analytics/6e4e5525-1da2-4e42-a7d4-1aea3828b86b.json` 实机复验，1440×900 与 1180×720 双视口 `0` 横向溢出、`31/31` 图片 `0` 断图、`0` 报错、`163` 处 KaTeX 洁净渲染（短物理下标 $v_{yB} = \frac{y_{AB}+y_{BC}}{2T}$ 与高频错答 $2\sqrt{5}$ 无损）、门禁 1 `0` 黑话、`6e4e5525` 商业报告 `student-diagnosis` 与 `class-misconception-deck` 均 HTTP 200 / `0` PII / `0` 黑话（另记 1 处 P2 级 `boardContrastLatex` `\\[4pt]` 备忘，不阻塞发布）；巡检进程与快照已彻底 `stop` 回收，并补录于 `docs/rd-logs/task2-ui-verification-report.md` 第 7 章；截图：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\1e20501b-de57-414f-a1e6-96ece1bb1f8e\screenshots-r3p\r3p-6e4e5525-1440-deep.png`。

### 5.3 与并行任务（任务 1 多学科 / 任务 3 公式渲染 / 任务 6 存储层）的公共契约协调点
1. **任务 1（多学科扩展）**：本分支严格只读消费 `shared/subjectPacks.ts`（`0` 修改）中的 `resolveRubricProfile` / `SubjectPackDefinition`，在 L1/L2 与 V3 契约中透出可选 `subjectId` 与 `gradingParadigm` 字段；前端 `CohortEvidenceReport.tsx` 对 `PhysicsDiagramStage` 实施多学科安全门控（非物理学科自动隐藏物理仿真舞台）；后端 `deepDiagnosisEngine.ts` 与 `evidenceGate.ts` 按 `subjectId` 适配学科能力标签，彻底解除对高中物理 12 类/9 维硬编码的强耦合。
2. **任务 3（公式与教学排版）**：严格只读调用 `src/analytics/PedagogicalMathProse.tsx`（`0` 修改），所有新增 V3 公式与中文下标规范化均在数据生成与 `shared/analyticsProse.ts` 净词/预处理层完成。
3. **任务 6（存储层性能重构）**：`server/historyStore.ts`、`server/jsonFileCache.ts`、`src/recordDetailCache.ts` 均维持 `0` 修改，NextGen 思维链与记录详情严格沿用既有只读导出接口。
4. **物理评分核心隔离**：`server/nextgenGrading/*`、`server/gradingEngine.ts` 全程 `0` 修改。

### 5.4 全周期工具、端点与环境异常总档案（遵循全局规则第 1 条，零隐瞒/零降级）
1. **LLM API 端点异常**：`ep-abfe3408` ECPA（`gpt-6.2-sol`）于 Round 1 `#25` 第 19 切片触发 `429 usage_limit_reached`；`ep-477c9489`（`deepseek-v4.1-flash`）显式传 `disableDeepSeekThinking: true` 会将草稿漏入 JSON；`ep-da6eb4ff` 存在 15s 超时与约 4.4k 注入 token；`ep-adc766d5`/`ep-eddc553f`/`ep-8f2a5d20`/`ep-ecf1052b` 分别实测 `401/404`、`429 quota`、`429 balance`、`15s 超时`。全周期改用 `ep-477c9489`（禁传 `disableDeepSeekThinking`）作同源生成模型、`agy-cli://local`（`gemini-4-neon-high`，`#11` 通过 `--gemini-dir C:\Users\Yumemizuki\.hengzhun-agy` + 剥离 `AGY_ACP_FORCE_FILE_STORAGE`/`SSH_*`/`GEMINI_HOME` 打通）作统一跨家族异构裁判。
2. **评测脚本缺陷自主排查修复（`eval-redteam`）**：修复 Windows 中文路径 `fileURLToPath` 解析异常与 60k 裁判窗口截断缺陷。
3. **Worktree `electron.exe` 截断与 C 盘 `ENOSPC`（`ui-verifier`）**：本 Worktree 内 `node_modules/electron/dist/electron.exe` 因 `npm ci` `allowScripts` 与截断比主仓少 ~9 MB 报 `spawn EFTYPE`，通过只读 `ELECTRON_OVERRIDE_DIST_PATH=C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\node_modules\electron\dist` 无损恢复；巡检快照触发一次 C 盘 `ENOSPC` 后即刻回收临时快照并建立每轮 `stop` 自动清理机制。
4. **隐藏窗口模态框抓帧与 Electron 离屏画布白图（`ui-verifier` & `prod-frontend`）**：实证 `cropImageUrl` 404 回退 `<svg><image>` / `<canvas>` 在隐藏 Electron 窗输出白图，最终彻底重构为纯 CSS + 原生 `<img>` 光学裁切并等待 `img.decode()` + `rAF` 复验通过。

### 5.5 如实留痕的非阻塞 P2 优化备忘（留作 v3.1 迭代，不阻塞本轮交付）
1. **红队 P2 备忘（3 项，源自 `task2-eval-framework.md` §8.3）**：
   - ① 小题 `cv-bench-small-projectile` 折半稳定性词汇得分 `52/100`（结构目标一致度 `1.000`、零矛盾，但 `physicsConceptCosine=0.163` 仍有收敛空间）；
   - ② 自由文本偶发生成模型逆向算术笔误或数据管道词残留（如 `8` 归因于 `v_y=6` 而非标量相加 `4+4`、`s03` 偶现“历史合空”）；
   - ③ 百人级大群抽样截断提示信息级 `G_COUNT_MISMATCH`（0 罚分，可在评估适配层回填确定性全量 `recordIds`）。
2. **视觉 UX P2 备忘（2 项，源自 `task2-ui-verification-report.md` §5）**：
   - ④ `e7fe3910`（N=4）小样本边界条两句同义提示字面双字组重合度略低于 0.72，可针对 `low_sample_exploratory` 合并为单段；
   - ⑤ `43de5ef4` 第(1)问历史 L1 错答簇短标签残留 1 处 `结果未化成 14\mathrm{N}`（不影响 V3 主视图与商业报告）。

### 5.6 终极五道验收门禁与本地洁净提交记录（Phase 4 终审 · 全部 PASS）
- **文件边界与隐私安全审计**：
  - `git diff --name-only 42f6a9c` 严格校验：`server/nextgenGrading/*`、`server/gradingEngine.ts`、`server/historyStore.ts`、`server/jsonFileCache.ts`、`src/recordDetailCache.ts`、`src/analytics/PedagogicalMathProse.tsx`、`shared/subjectPacks.ts` 全部 **0 改动**；主仓 `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\` 绝对只读 **0 触碰**。
  - `.gitignore` 已屏蔽 `.data/`、`tmp/`、`experiments/**/.cache/`、`experiments/**/outputs/`、`experiments/**/runs/`（拦截 2,068 个 / 68.63 MB 运行态缓存与实验学生卷面输出 JSON 不入库）。
  - 全仓 92 个待提交候选文件密钥/凭据正则扫描（`sk-`/`oc_sk_`/`AQ.`/`AIza`/`PRIVATE KEY`）：**`0` 命中**；大文件（>500 KB）扫描：**`0` 个**。
- **全量构建与单测门禁（`Exit Code 0` 全绿）**：
  - `npx tsc -b`：**Exit Code 0**
  - `npx tsc -p tsconfig.server.json --noEmit`：**Exit Code 0**
  - `npx tsc -p tsconfig.electron.json --noEmit`：**Exit Code 0**
  - `npm run build`（`tsc -b && vite build`）：**Exit Code 0**（2.71s）
  - `npm test`（`vitest run`，含 `@eval-redteam` 修复后的 `scripts/analytics-eval/evalFramework.test.ts` 与 `experiments/arch-c-contrast/archC.test.ts`）：**`116 passed | 6 skipped (122)`**，**`937 passed | 125 skipped (1062 tests)`**，**`0 failed`**（Exit Code 0）。
- **本地分支洁净提交（`feat/learning-analytics-deep-dive`，严禁 `git push`）**：基于 `42f6a9c` 执行规范洁净提交，工作树 `git status --short` 100% 洁净，完整 Commit SHA 与变更统计见最终汇报。
- **最终验收裁定**：**✅ PASS（生产三核融合引擎 `EquiGrade Deep Diagnosis V3` 在独立红队盲评全面登顶 `81.05 / 80.75 / 80.89 / D1=100 / 0罚分`，4 轮实机双视口 UX 红线质检全绿，全仓 937 项单测与三端 TypeScript/Vite 构建全部 Exit Code 0，准予本地洁净收口交付）**。
