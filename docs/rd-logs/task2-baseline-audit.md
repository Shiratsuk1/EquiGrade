# 衡准 EquiGrade · 任务 2：学情诊断深度攻坚 — 现状代码与真实数据基线审计报告

> **审计角色**：`data-auditor`（现状代码与真实数据审计官 + 实验沙盒负责人）  
> **工作区路径**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149`（分支：`feat/learning-analytics-deep-dive`）  
> **主仓只读源**：`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\.data`（严禁写入/修改，已完整隔离复制至本 Worktree `.data/`）  
> **基线日期**：2026-11-28

---

## 一、 实验沙盒就绪、安全边界与测试/构建基线

### 1.1 独立 `.data/` 只读沙盒副本核验
已通过 `robocopy /E /MT:16` 与 `Copy-Item` 将主仓核心真实数据完整复制至 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\.data`：

| 数据目录 / 文件 | 类型 | 文件数 / 大小 | 用途说明 |
|---|---:|---:|---|
| `.data/history-records/` | 目录 | 19 文件（18 有效 `.json` 分片 + 1 历史残留 `.tmp`），154.27 MB | 全部真实历史答卷批改记录分片 |
| `.data/history-assets/` | 目录 | 4,310 文件，604.31 MB | 原始答卷扫描图、题图与自动裁剪手写局部切片 |
| `.data/learning-analytics/` | 目录 | 7 文件，0.15 MB | 历史 L2 学情简报缓存与 1 份 `evidence-edition.json` |
| `.data/history-annotations/` | 目录 | 601 文件，0.57 MB | 2 个模板的历史逐卷标注与聚类合成缓存 |
| `.data/history.json` | 文件 | 243,376 bytes | 19 个模板的元数据、题干、锁定评分标准与索引 |
| `.data/model-config.enc.json` & `.data/master.key` | 文件 | 4,668 B / 44 B | AES-256-GCM 加密模型配置与 32 字节主密钥（零明文泄露） |
| `.data/product-mode.json` & `.data/latex-display-cache.json` | 文件 | 267 B / 58,146 B | 运行模式与 LaTeX 展示缓存 |

- **Git 隔离核实**：`git check-ignore -v .data .data/master.key .data/model-config.enc.json .data/history.json` 全部命中 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\.gitignore` 第 18 行（`.data/`）；`git status --short` 零未忽略敏感文件暴露。
- **残留文件异常标注**：`.data/history-records/bba96338-43a7-40a0-8e1f-74d7e46793fa.json.89234aec-0a9f-4bab-b3f6-9b7853b336db.tmp` 为历史中断原子写入遗留文件；实验脚本扫描分片时必须严格按 `.endsWith(".json")` 过滤。

### 1.2 构建与测试基线（实测结果）
在 Worktree 安装独立 `node_modules/`（`npm ci --prefer-offline --no-audit --no-fund`，489 packages，18s）后实测全量构建与单测基线：

| 校验项 | 命令 | 结果 | 详情 |
|---|---|---|---|
| TypeScript 全栈类型检查 | `npx tsc -b` | **PASS (Exit 0)** | 零类型错误 |
| Server 类型检查 | `npx tsc -p tsconfig.server.json --noEmit` | **PASS (Exit 0)** | 零类型错误 |
| Electron 类型检查 | `npx tsc -p tsconfig.electron.json --noEmit` | **PASS (Exit 0)** | 零类型错误 |
| Vitest 全量单测套件 | `npm test` | **PASS (Exit 0)** | **113 passed \| 6 skipped (119 files)**，**915 passed \| 125 skipped (1040 tests)**，耗时 12.81s |

其中学情与报告核心测试全绿：
- `server/learningAnalytics.test.ts`（18 passed）
- `server/historyAnnotations.test.ts`（4 passed）
- `shared/analyticsProse.test.ts`（5 passed）
- `src/LearningAnalyticsPage.test.ts`（18 passed）
- `src/analytics/newFeatures.edge.test.ts`（6 passed）
- `src/analytics/physicsDiagrams/physicsDiagrams.test.ts`（11 passed）
- `src/analytics/swingBeltFlight.test.ts`（4 passed）
- `server/reports/studentDiagnosisReport.test.ts`（6 passed）
- `server/reports/classMisconceptionDeck.test.ts`（4 passed）
- `server/reports/reportRoutes.test.ts`（2 passed）
- `electron/analyticsPdfExport.test.ts`（10 passed）

---

## 二、 真实 LLM 加密配置解密与 API 连通性实证

通过 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\configStore.ts`（`readModelConfig()`）与 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\modelClient.ts`（`callStructured()`，严格 `json_schema`）在不修改任何配置文件的前提下，对全部已配置端点进行了真实只读探测（严禁回显或记录任何明文 Key）：

### 2.1 当前路由配置现状
- 全局主渠道（`teacher`）：`agy-cli://local`（`本机 AGY（ACP）`，`visionModel`/`textModel`: `gemini-4-neon-low`）
- `history_answer_annotation` → 指向扩展端点 `ep-477c9489`（OpenCode Go / `deepseek-v4.1-flash`）
- `history_annotation_synthesis` → 指向 `teacher`，模型覆写 `gpt-6.2-sol`（`reasoningEffort: medium`）
- `cohort_learning_analytics` → 指向 `teacher`（`reasoningEffort: high`）

### 2.2 全端点实时连通性与严格 `json_schema` 探测表

| 端点 ID | 名称 | Base URL | 实测模型 | 原始 HTTP `json_schema` | 官方 `callStructured()` | 延迟 | 实证结论与异常细节 |
|---|---|---|---|---|---|---:|---|
| **`ep-477c9489`** | OpenCode Go | `https://opencode.ai/zen/go/v1` | `deepseek-v4.1-flash` | **HTTP 200 OK** | **OK** | 2,480–2,522 ms | **主力推荐（`cost: 0` Go 额度，37 模型可用）**；实测发现传入 `disableDeepSeekThinking: true` 会导致草稿文本泄漏进 JSON 字符串字段，**不开启该开关时输出极干净**；`/v1/models` 含 `deepseek-v4.1-flash`、`glm-5.3`、`kimi-k3`、`qwen3.8-max` 等（`deepseek-v4-pro` 返回 HTTP 400） |
| **`ep-abfe3408`** | ECPA | `http://192.168.31.34:18317/v1` | `gpt-6.2-sol` | **HTTP 200 OK** | **OK** | 2,852–4,246 ms | **强推理主力推荐**；严格 `json_schema` 输出极干净，token 账单无额外注入（`/v1/models` 共 37 模型；注：`acp/gemini-4-hydrogen-low` 返回 HTTP 400） |
| `ep-da6eb4ff` | NIKO GPT | `https://nikoapi.xyz/v1` | `gpt-6.2-sol` | HTTP 200 OK (3,943 ms) | **超时 (15,002 ms)** | 3.9–15+ s | 不稳定；网关额外注入约 4,368 prompt tokens，不建议作批量实验主端点 |
| `ep-adc766d5` | ACP | `http://192.168.31.34:3425/v1` | `gemini-4-neon` / `agy-cli/gemini-4-hydrogen` | **404 / 401** | 不可用 | 744–4,410 ms | `/v1/models` 存活（17 模型，需 `provider/model` 前缀），但调用 `agy-cli/gemini-4-hydrogen` 返回 HTTP 401 未授权 |
| `ep-eddc553f` | GEMINI官KEY | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-4-neon` | **HTTP 429** | 不可用 | 1,746 ms | Google 官方配额耗尽（`You exceeded your current quota`） |
| `ep-8f2a5d20` | AIGO0 GEMINI | `https://api.aigo0.com/v1` | `gemini-4-hydrogen` | **HTTP 429** | 不可用 | 2,314 ms | 账户余额不足（`INSUFFICIENT_BALANCE`） |
| `ep-ecf1052b` | tokenshop | `https://vvvvvip.tststs.shop/v1` | `gemini-4-neon` | **15s 超时** | 不可用 | >15,000 ms | `AbortError: This operation was aborted` |
| `ep-c7a26dac` | AGY CLI 本地 | `agy-cli://local` | `gemini-4-neon-low` | N/A (ACP 进程) | **测试挂起** | >60s | 本机存在 `C:\Users\Yumemizuki\AppData\Local\agy\bin\agy.exe`，但在嵌套 Worker 沙盒内通过 `callStructured` 拉起本地常驻进程无输出挂起（已手动终止），实验阶段建议统一走 `ep-477c9489` 与 `ep-abfe3408` HTTP 通道 |

### 2.3 工具与环境异常完整通报（符合全局规则第 1 条）
1. **`npm ci` 安装脚本告警**：`esbuild@0.28.1` 与 `electron-winstaller@5.4.0` 的 `install` 脚本受本机 npm `allowScripts` 策略跳过，但实测 `vitest`、`tsc` 及 `.\node_modules\.bin\tsx.cmd <file.ts>` 均正常运行（`npx tsx -e` 在 PowerShell 多行传参下存在挂起，推荐始终通过脚本文件执行 `.\node_modules\.bin\tsx.cmd <script.ts>`）。
2. **`ep-477c9489` 禁用思考模式异常**：对 OpenCode Go 的 `deepseek-v4.1-flash` 显式传 `disableDeepSeekThinking: true` 时，虽然 JSON 合法，但字段值中会混入自言自语草稿文本；保持默认思考模式（不传该标志）则严格返回纯净 JSON。
3. **5 个不可用/高抖动端点**：上述 `ep-eddc553f`、`ep-8f2a5d20`、`ep-ecf1052b`、`ep-adc766d5`、`agy-cli://local` 均已如实排查定位；因 `ep-477c9489`（`deepseek-v4.1-flash`）与 `ep-abfe3408`（`gpt-6.2-sol`）均已 100% 实测通畅，**无需用户介入即可支撑全蜂群双模型真实实验与盲评**。

---

## 三、 全量真实历史答卷与批改数据资产盘点

### 3.1 全部 19 个模板与 18 个有效分片总账（全量为高中物理）
按 `selectEffectiveRecords` 规则（排除 `status === "failed"` 及被 `previousResultId` 覆盖的旧重评版本）统计，全库共 **19 个模板**、**1,896 条原始记录**、**1,875 条有效去重记录**（21 条被重评覆盖，0 条 failed），涵盖 4 套历史/现役批改管线（`nextgen_large`、`nextgen_small`、`large_question`、`small_question_staged`、`vision_direct`）：

| # | Template ID（前8位） | 题目名称 | 题型 | 满分 / 小问 / 得分点 | 有效份数 (原始) | 均分 / 得分率 | 中位数 / σ | 满分 / 零分 | 主管线 | 关键证据完整率（OCR / EvLines / Decisions / Quotes / CoT / Crops） |
|---:|---|---|---|---:|---:|---:|---:|---:|---|---|
| 1 | `b8670dcb` | 高一物理试题（变摩擦+圆弧斜抛） | `large` | 10 / 2 / 10 | **378** (379) | 4.56 (45.6%) | 4 / 3.20 | 73 / 37 | `large_question` | OCR 100% · Ev 98% · Dec 100% · Quote 66% · CoT 0% · Crop 100% |
| 2 | `6e4e5525` | 研究平抛物体运动实验 | `small` | 6 / 3 / 3 | **332** (338) | 2.87 (47.8%) | 2 / 2.20 | 87 / 73 | `small_staged` (330) + `nextgen` (2) | OCR 0% · Ev 1% · Dec 100% · Quote 99% · CoT 1.5% · Crop 100% |
| 3 | `fa8f8055` | 探究弹簧弹力与形变量的关系实验题 | `small` | 5 / 5 / 5 | **331** (333) | 3.35 (67.0%) | 3 / 1.17 | 54 / 9 | `small_staged` (330) + `nextgen` (1) | OCR 0% · Ev 0% · Dec 100% · Quote 99% · CoT 0% · Crop 100% |
| 4 | `bba96338` | 16.板块模型与弹性正碰综合问题 | `large` | 12 / 3 / 12 | **247** (247) | 6.01 (50.1%) | 6 / 3.56 | 15 / 16 | `nextgen_large` (247) | OCR 0% · Ev 97% · Dec 100% · Quote 97% · **CoT 100%** · Crop 100% |
| 5 | `43de5ef4` | 高三物理解答题：悬绳摆动、传送带与平抛落圆弧 | `large` | 20 / 3 / 15 | **95** (99) | 6.06 (30.3%) | 6 / 5.74 | 3 / 31 | `large_question` (92) + `nextgen` (3) | OCR 97% · Ev 68% · Dec 100% · Quote 49% · CoT 5% · Crop 100% |
| 6 | `449cf71b` | 第11题（比例/定量3空） | `small` | 6 / 3 / 3 | **83** (83) | 1.76 (29.3%) | 2 / 1.90 | 6 / 37 | `small_staged` | OCR 0% · Ev 0% · Dec 100% · Quote 82% · CoT 0% · Crop 100% |
| 7 | `12f17d08` | 11.理想气体循环过程碰撞频率与吸放热分析 | `small` | 4 / 2 / 2 | **82** (82) | 1.90 (47.5%) | 2 / 1.39 | 18 / 22 | `nextgen_small` | OCR 0% · Ev 100% · Dec 100% · Quote 100% · **CoT 100%** · Crop 100% |
| 8 | `a8b7f5ab` | 9.玻璃砖视深折射现象及光速比 | `small` | 6 / 3 / 3 | **82** (82) | 5.00 (83.3%) | 6 / 1.44 | 50 / 2 | `nextgen_small` | OCR 0% · Ev 99% · Dec 100% · Quote 99% · CoT 100%* · Crop 100% |
| 9 | `df43486b` | 10.张紧绳上单摆受迫振动与摆长振幅关系 | `small` | 6 / 3 / 3 | **82** (82) | 2.24 (37.3%) | 2 / 1.96 | 11 / 24 | `nextgen_small` | OCR 0% · Ev 100% · Dec 100% · Quote 100% · CoT 100%* · Crop 100% |
| 10 | `03864664` | 光电效应实验观测与规律分析 | `small` | 5 / 5 / 5 | **74** (74) | 2.64 (52.8%) | 3 / 1.48 | 9 / 6 | `small_staged` | OCR 0% · Ev 0% · Dec 100% · Quote 100% · CoT 0% · Crop 100% |
| 11 | `0d8e7ee1` | 一定质量理想气体循环过程状态参量与吸放热 | `small` | 6 / 3 / 3 | **72** (72) | 4.92 (82.0%) | 6 / 1.37 | 40 / 1 | `small_staged` | OCR 0% · Ev 0% · Dec 100% · Quote 99% · CoT 0% · Crop 100% |
| 12 | `e7fe3910` | 钍基熔盐堆核反应与半衰期计算 | `small` | 4 / 2 / 2 | **4** (4) | 4.00 (100%) | 4 / 0.00 | 4 / 0 | `small_staged` | 全员满分小样本（防幻觉/防造错红队样本） |
| 13 | `7aa3b28b` | 高中物理题目与参考评分标准原子化规则 | `large` | 16 / 3 / 13 | **4** (5) | 10.50 (65.6%) | 12.5 / 3.77 | 0 / 0 | `vision_direct` | 小样本大题，无 `modelCalls`/无 crops |
| 14 | `ace13df0` | 圆弧槽、滑块运动与弹性碰撞 | `large` | 16 / 3 / 13 | **4** (10) | 12.25 (76.6%) | 13.5 / 3.77 | 1 / 0 | `nextgen` (1) + `unknown` (3) | 高重评率小样本（10 条原始记录仅 4 有效） |
| 15 | `00000000` | 网页自动改卷测试 · 竖直圆轨道（`builtIn: true`） | `large` | 18 / 4 / 15 | **3** (3) | 11.67 (64.8%) | 12 / 4.50 | 0 / 0 | `vision_direct` | 内置演示模板（无外部分片，内联于 `history.json`） |
| 16 | `7aea1db7` | 第9题 | `small` | 4 / 2 / 2 | **2** (2) | 3.00 (75.0%) | 3 / 1.00 | 1 / 0 | `small_staged` | 极小样本（N=2） |
| 17 | `79557ee7` | 16.木板木块弹性碰撞与摩擦生热临界问题 | `large` | 12 / 3 / 12 | **0** (0) | - | - | 0 / 0 | - | 空模板（无答卷） |
| 18 | `3c1d666f` | 第11题 | `small` | 3 / 3 / 3 | **0** (0) | - | - | 0 / 0 | - | 空模板（无答卷） |
| 19 | `793d888c` | 第10题 | `small` | 2 / 2 / 2 | **0** (0) | - | - | 0 / 0 | - | 空模板（无答卷） |

> **关键数据边界确认（`confirmed`）**：
> 1. **跨模板零考生主键关联**：全库所有正式批次的 `studentId` 均为智学网单题脱敏哈希（如 `网页答卷 zhixue:3485d053`），经两两交集核查，**任意两个正式模板之间 `studentId` 交集为 0**（仅 `7aa3b28b` 与 `ace13df0` 共享 1 条本地测试样本）。因此，跨题分析只能在「群体能力维/题型共性」层面进行，严禁假定跨模板存在同一学生 ID 追踪。
> 2. **思维链（CoT）存放位置**：并非在 `modelCalls[].reasoningContent`，而是深藏于 `modelCalls[].details.response.reasoningContent`（NextGen 管线如 `bba96338`、`12f17d08` 覆盖率 100%），而现有学情管线 **0% 读取了该字段**。
> 3. **历史学情缓存盘点**：`.data/learning-analytics/` 仅覆盖 4 个模板（`43de5ef4`、`b8670dcb`、`6e4e5525`、`fa8f8055`），其中仅 `43de5ef4` 存在 1 份人工/编辑版 `evidence-edition.json`（含 `scopeNote` 审计腔外泄与极小分母如 `denominator: 2`）；`.data/history-annotations/` 仅覆盖 2 个模板（`43de5ef4` 完整，`b8670dcb` 仅有 493 条逐卷缓存但无 `synthesis` 文件）；其余 7 个主力正式批次（包括 247 份最新 NextGen 大题 `bba96338`）尚无任何 L2 或标注产物。

---

## 四、 真实答卷高价值教学现象深度挖掘（附实证案例清单）

通过对全部 11 个主力正式批次的逐卷数据剖析，发现 **五大被现有平均分与高频错答排行严重掩盖的高价值教学现象**：

### 4.1 现象一：「同分不同错因」的剧烈隐性分层（Same-Score Divergent Mechanisms）
现有报告按总分分档（优秀/良好/及格/待强化）或仅看单问均分，完全掩盖了同一总分背后的迥异认知断层：

- **案例 1A — `bba96338`（Q16 板块模型与弹性正碰，N=247，总分 12）中 `6/12 分`（共 25 人，裂分为 6 种完全不同的得分画像）**：
  - `recordId: b6a11194-d68b-48a0-8d70-a19efdfe6e0d`（`zhixue:3485d053`，得分 `1:4 | 2:2 | 3:0`）：第(1)问全对；第(2)问弹性正碰速度 $v_{B1}=-\frac{1}{7}v_0, v_{C1}=\frac{4}{7}v_0$ 正确，但**漏做「碰后 A、B 再次共速与速度比较」（`2_3`/`2_4` `not_present`）**，第(3)问空白。属于「建模能力达标、多阶段收尾与时间分配不足型」。
  - `recordId: 167e2af9-74c2-4618-bb7f-5a58c9ff28c5`（`zhixue:281a46de`，得分 `1:2 | 2:4 | 3:0`）：第(2)问反而拿了**满分 4/4**，第(1)问却把匀加速位移公式写成量纲错误的 **`d = t \cdot a`**（得出 $d=\frac{5}{7}v_0$）；第(3)问把第一次共速相对位移当成整块木板长度 **`S_A - S_B = L`**。属于「高阶碰撞熟稔、但基础运动学公式笔误 + 相对位移阶段混淆型」。
  - `recordId: fa6b9c8b-7a0d-41af-9f0c-baa208a8f620`（`zhixue:911bd886`，得分 `1:1 | 2:4 | 3:1`）：同样第(2)问满分 4/4，第(1)问错把木板 B 的质量 $2m$ 代成 $m$（卷面原迹：**`f = \mu \cdot 5m \cdot g = ma, a = 5\mu g`**），第(3)问能量守恒方程已列出但系数留空（`Q = mv_0^2`）。属于「受力对象质量张冠李戴型」。
- **案例 1B — `b8670dcb`（高一变摩擦+圆弧斜抛，N=378，总分 10）中 `3/10 分`（共 83 人，裂分为 4 种画像）**：
  - `recordId: a7bc6e0d-832b-45bd-a9aa-7a16b7b34e39`（`zhixue:bbe33973`，`1:3 | 2:0`）：第(1)问满分，第(2)问完全未得分。
  - `recordId: 67e07273-c589-4357-a15d-f2b869017c23`（`zhixue:b87de549`，`1:1 | 2:2`）：第(1)问尝试微元累加写错（**`W_{f}=\sum fx=\sum umgx=\sum x^{2}\frac{u_{0}}{x_{0}}mg`**），第(2)问零碎拿了 `2-3`/`2-6` 两个基础步骤分。
  - `recordId: 6d865ad6-8b14-4871-93b8-4335043a4896`（`zhixue:ba07e9fa`，`1:0 | 2:3`）：第(1)问用平均加速度但把减速写成加速（**`v_B^2 - v_0^2 = 2a_{AB}x_0 \Rightarrow v_B=\sqrt{3\mu_0 g x_0}`**），但第(2)问实际拿了 `2-1`/`2-3`/`2-6` 共 3 分！
- **案例 1C — `03864664`（光电效应实验，N=74，总分 5）中 `4/5 分`（共 15 人，均匀分散在 5 种完全正交的失分点）**：
  - 仅失第(1)空电极概念：`5c92f730-1b0a-47d4-8d95-177f87d0bd9c`（`zhixue:6c102fae`，写 `阴极`）；
  - 仅失第(2)空遏止电压电源极性：`261535aa-341d-4123-98ca-5ac5470215c1`（`zhixue:d762d81a`，写 `左正右负`）；
  - 仅失第(3)第1空**有效数字尾零规范**：`eb6c2aec-fe23-4b51-ad6a-0a589f1c3b13`（`zhixue:18249bbd`，写 `5\times 10^{14}` 缺 `.0`）；
  - 仅失第(3)第2空或第(4)空留白：`83c7846a-858a-4036-835a-ffa91663d37e`（`zhixue:929d8a0d`）、`2bf02d91-e836-42ad-a505-428d95552912`（`zhixue:ad891bbd`）。
- **案例 1D — `fa8f8055`（弹簧实验，N=331，总分 5）中 `3/5 分`（共 107 人）裂分为 10 种画像，`4/5 分`（共 104 人）裂分为 4 种画像**：其中 `1:0|2_1:1|2_2:1|2_3:1|3:1`（仅错多选 `AB` 漏 `C`，48人）与 `1:1|2_1:1|2_2:1|2_3:0|3:1`（仅错原长写 `3` 漏估读尾零 `3.00`，35人）在分数上完全无法区分，但教学干预完全不同（概念边界 vs 估读规范）。

### 4.2 现象二：跨小问条件失分跳跃与「真传导 vs 逆序免疫」模式
现有 L1 逐小问孤立统计，完全不计算小问间条件概率矩阵与跨问因果/免疫分支：

| 模板 | 跨小问路径 | 前问失分时后问失分率 | 前问满分时后问失分率 | 差值 Δ | 逆序免疫（前错后对）人数 | 物理教学解读 |
|---|---|---:|---:|---:|---:|---|
| `03864664` 光电效应 | `(3)第2空 → (4)` | **95.5%** (42/44) | **20.0%** (6/30) | **+75.5%** | 2 | 截止频率/逸出功 $W_0$ 计算直接作为第(4)空最大初动能方程输入，强因果依赖 |
| `6e4e5525` 平抛实验 | `(2)第1空 → (2)第2空` | **100.0%** (59/59) | **39.1%** (36/92) | **+60.9%** | 0 | 时间间隔 $T$（或 $v_0$）算错则后空必错，无一幸免 |
| `449cf71b` 第11题 | `11-1 → 11-2` | **97.4%** (37/38) | **53.3%** (24/45) | **+44.1%** | 1 | 阶梯型阻断，第1空比例错导致第2/3空全盘崩塌（`11-2→11-3` 为 100% vs 72.7%） |
| `bba96338` Q16 板块 | `(1) → (2)` | **76.2%** (93/122) | **36.8%** (46/125) | **+39.4%** | **29** | **高价值反例**：29 人第(1)问未拿满分却在第(2)问拿满分（因为第(2)问仅依赖共速 $v_1=\frac{5}{7}v_0$，与第(1)问位移 $d$ 算错解耦！） |
| `df43486b` 单摆受迫 | `10-1 → 10-3` | **93.8%** (45/48) | **61.8%** (21/34) | **+32.0%** | 3 | 第1空周期算错（$\frac{\sqrt{6}}{3}t_0$，共 32+ 人）直接传导至第3空摆长公式（$\frac{gt_0^2}{6\pi^2}$，22+ 人） |
| `43de5ef4` 传送带 | `(1) → (2)` | **95.7%** (44/46) | **65.3%** (32/49) | **+30.4%** | **2** | 逆序实证：`cb2f7317-ce40-439e-8d1e-b8c1e317db39` 与 `45563180-ebd3-4094-a129-5c4266100dba` 第(1)问停在符号式 $F_{\max}=\frac{7}{5}mg$ 未代数值而失分，但第(2)问仍准确代入 $v_B=2\text{ m/s}$ 拿满 7/7 分！ |

### 4.3 现象三：高分段隐性薄弱点（Top-Tier Hidden Blind Spots）
拔尖学生往往总分在 75%–92%，在宏观统计中被归入「优秀档」掩盖，但实证显示其失分极度集中在 3 类隐性盲区：
1. **符号规范与量纲自检缺失（临门一脚丢 1~2 分）**：
   - `bba96338` `recordId: 07cca3e4-9d24-45a0-8352-e2d782694d45`（`zhixue:42965ab4`，**11/12 分**）：前 11 步全对，最后一步写成 **`L = \frac{85v^2}{343\mu g}`**（漏写下标 `0`，非题给量 $v_0$）失 1 分；
   - `bba96338` `recordId: 7009c5a8-2c12-4170-8ba1-3261a0c5e3e1`（`zhixue:d7ffc857`，**9/12 分**）：第(1)问写出 **`d = \frac{5v_0}{49\mu g}`**（漏平方，量纲实为时间而非位移），第(3)问算术化简误算成 $\frac{278}{343}mv_0^2$。
2. **高阶能量系统边界漏项**：
   - `bba96338` `recordId: 212932f3-5d78-4115-9768-45cffa7da4c7`（`zhixue:b659213a`，**9/12 分**）：前两问 8/8 满分，第(3)问写 **`Q = \frac{1}{2}\cdot 5mv_0^2 - \frac{1}{2}\cdot(2m+5m)\cdot v_{\text{共}}^2`**，**系统能量守恒方程漏掉木块 C 的碰后动能项 $-\frac{1}{2}(3m)v_{C1}^2$**。
3. **几何投影函数误用与极值留白**：
   - `b8670dcb` `recordId: 5367ad78-b77f-4bcf-a996-1eaf6da0804c`（`zhixue:cb44d374`，**8/10 分**）：前 5 个核心步骤全对，唯独在 `2-5` 步误用 **`R = \frac{\Delta h}{\tan\theta}`** 代替 $h_C=R(1-\cos\theta)$，导致 $F_N=(4\sqrt{3}+1)mg$；
   - `43de5ef4` `recordId: 45984f2e-3ad1-48a5-be50-589e7a5b7f8c`（`zhixue:5dd604e4`，**13/20 分**）与 `647e2f5c-3872-465e-b664-a0f01f7a97f7`（`zhixue:63885df3`，**13/20 分**）：前两问 13/13 满分，第(3)问直接 **0 分留白**——说明高分段存在严重的「压轴问启动门槛/考场时间分配断层」。

### 4.4 现象四：低分段高杠杆提分点（Low-Scorer High-Leverage Gain Points）
- **`bba96338` 低分段（1–3 分）并非“什么都不会”，而是“起手建模已拿动量分，紧接着在牛顿第二定律研究对象质量上崩盘”**：
  - `recordId: bdb58687-91ff-4dd9-bfe0-aeed2169eadb`（`zhixue:ad1c74ff`，**1/12 分**）：第(1)问已拿 `1_1` 动量守恒分，却写 **`m_A a = m_A g\mu \Rightarrow a = g\mu`**（错拿 A 的质量而非 B 的 $2m$），且第(2)问把碰撞质量写成 **`7m \cdot \frac{5}{7}v_0 = 7mv_1 + 3mv_2`**（误将 A+B 整体当作刚体与 C 碰撞）！只需纠正“木板与物块分离受力/瞬间碰撞不带动木块 A”两个对象界定，单生即可立涨 4–6 分。
  - `recordId: 96715655-86f2-4c52-8fa0-c5b665539ab6`（`zhixue:c0db6556`，**1/12 分**）：同样 `1_1` 得分，写 **`\mu mg = ma, t = \frac{a}{\bar{v}}`**（加速度-时间公式倒置）。
- **大题「已动笔但未结题（`attemptedMissingResult`）」的巨量隐藏杠杆**：
  - `bba96338` 第(3)问：空白 91 人，但**已动笔却未结题高达 70 人**（占总样本 28.3%）；其中 `3_1` 与 `3_3` 方程掌握率均达 31%，但 `3_2`/`3_4` 结果掌握率骤降至 13%/10%——例如 `d7871bd8-1130-4412-9c49-59485fc31bf5`（10/12分）写到 **`二式相加 Q =`**、**`故 L = s_1 + s_2 =`** 停笔。
  - `b8670dcb` 第(2)问：**已动笔未结题 165 人（43.7%）**；而 `2-6`（B点向心力方程）掌握率高达 **59%**，远超前序几何步骤 `2-2`（28%）、`2-4`（21%）——呈现典型的“跳过中间几何、直接抢写末步向心力公式”非单调模式。

### 4.5 现象五：疑似 OCR/转录噪声、模型复核冲突与历史数据 Schema 迁移陷阱
若诊断引擎不识别以下数据噪声，极易产生伪诊断或虚假统计：
1. **NextGen 盲读/判分冲突与未仲裁残缺卷**：
   - `bba96338` 共 4 份触发 Stage 3 仲裁，1 份处于 `needs_review`：如 `recordId: 4c24dbb8-2af1-448b-8bab-66141ab3a141`（`zhixue:5935fec3`，4/12 分）触发 `low_confidence_review` 且 `2_1`~`2_4` 全部“缺少模型判断”；`5cc49d7f-08d6-45a7-ac17-4944efb67c41`（9/12 分）卷面识别为 `Q = \frac{45}{313}mv_0^2`（疑似将 `425/343` 误读为 `45/313`！）；`acf54ed0-970d-4697-9ca7-d8cdf0beb50c` 触发 `prior_anchor_flip`。
2. **旧 OCR 管线 `needs_review` 缺失审验噪声**：
   - `b8670dcb` 有 **16 份** `needs_review` 记录（如 `2806b11e-4c3b-40b1-8656-372541fe84d1`、`3ab962ed-262e-4731-99e6-73aff6201863`），原因均为旧管线“not_present 缺少完整 OCR 区块搜索范围”。
3. **同模板中途拆空 Schema 迁移分母陷阱**：
   - `6e4e5525`（平抛实验，N=332）有 **181 份**旧记录不含 `sub_2_1`/`sub_2_2`（仅 151 份有效参评），导致 2/6 分（128 人）中 83 人实为旧版未拆空样本；同时存在 4 个自然时间批次（B1: n=180 mean=2.53 vs B2: n=150 mean=3.29，差异显著达 +30.0%！）。
4. **平行班自然批次差异**：
   - `bba96338` 自动切出 B1（n=57，mean=5.46）与 B2（n=190，mean=6.17，相对差 +13.0%，属明显差异）；
   - `b8670dcb` 自动切出 B1（n=12，mean=3.25）、B2（n=109，mean=4.61）、B3（n=257，mean=4.60）。

---

## 五、 现有学情诊断代码全链路解剖与根本局限

已完整逐行通读以下生产代码：
- `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\shared\learningAnalyticsTypes.ts`（537 行）
- `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\shared\analyticsProse.ts`（571 行）
- `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\shared\modelPrompts.ts`（L232–301 学情三段系统提示词）
- `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\learningAnalytics.ts`（3,799 行）
- `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\learningAnalyticsProse.ts`（380 行）
- `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\historyAnnotations.ts`（684 行）
- `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\reports\reportRoutes.ts`、`reportCommon.ts`、`studentDiagnosisReport.ts`、`classMisconceptionDeck.ts`
- `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\src\LearningAnalyticsPage.tsx`（2,342 行）及 `src/analytics/`（`CohortEvidenceReport.tsx`、`ScorePointMasteryTable.tsx`、`PedagogicalMathProse.tsx`、`HandoutExporters.ts`、`SideBySideContrastBoard.tsx`、`BatchSliceSelector.tsx`、`AnalyticsPrintReportPage.tsx`）

### 5.1 架构现状总览：两条割裂的 L2 管线
现有后端实际存在两套并行的学情生成模式：
1. **旧直通模式（`includeHistoryAnnotations = false`）**：`computeCohortAnalyticsL1()` 确定性聚合 → `buildCompactL2PromptDigest()` 拼装紧凑统计摘要 → 1 次 LLM 调用产出 `CohortAnalyticsL2Briefing`。
2. **三阶段标注模式（默认 `includeHistoryAnnotations = true`）**：Stage 1 `history_answer_annotation`（逐卷 LLM 标注 `status`/`lastSupportedStep`/`firstBreak`/`downstreamEffects`）→ Stage 2 `history_annotation_synthesis`（把全班标注 JSON 一次性塞入单个 Prompt 聚类最多 8 条 findings）→ Stage 3 `cohort_learning_analytics`（结合 L1 摘要 + Stage 2 聚类一次性生成 `l2` + `evidenceFindings`）。

### 5.2 六大根本性架构局限（含精确代码位置与实证）

#### 局限 1：数据抽取层严重截断与失真（Evidence Truncation & Key-Collision Bugs）
1. **多变量答案聚类键碰撞 Bug（`server/learningAnalytics.ts:483-487`）**：
   `buildWrongAnswerClusterKey` 无条件执行 `rhs.slice(rhs.lastIndexOf("=") + 1)`。对多结果大题（如 `bba96338` 第(1)问 `t=..., d=...`、第(2)问 `v_{B1}=..., v_{C1}=...`、第(3)问 `Q=..., L=...`），**直接丢弃前面所有变量的错误值**！实证在 `bba96338` 造成 20 组跨错因硬合并（例如把 $t$ 算对但 $d$ 算错的卷子与 $t, d$ 全错的卷子混为一个簇；把 $v_{B1}=+\frac{1}{7}v_0$ 反号错误与 $v_{B1}=-\frac{1}{7}v_0$ 正确值混为一个簇）。
2. **海量高质量批改证据被彻底丢弃**：
   - `learningAnalytics.ts` 与 `historyAnnotations.ts` **0% 使用 `modelCalls[].details.response.reasoningContent`**（NextGen 批次 100% 保留了教师模型的逐行物理审验推理轨迹）、**0% 使用 `nextgenAudit.subquestions[].stage1Blind.inkSegments`（墨迹分层含划改内容 `struck_out`）**、**0% 使用 `nextgenAudit.subquestions[].conflictTriggers` / `symbolicPrecheck`**（导致 OCR/识别存疑样本与真实物理错卷同等混入诊断，无法做噪声降权或弃权）。
   - `extractAnnotationRecordInput()`（`historyAnnotations.ts:237-282`）遇到 `ocrTranscription.lines` 时直接忽略 `evidence.lines` 和 `decisions[].evidenceQuote`；且强制剔除所有 `crossed_out`（划掉）笔迹，丢弃了“学生本来写对却划掉改错”的高价值摇摆诊断信号。
   - `buildCompactL2PromptDigest()`（`learningAnalytics.ts:3170-3222`）对每个小问仅保留 **Top 4 错答簇 × 每簇最多 2 份 trace**、**Top 3 过程错式**、**Top 2 正例**，**完全丢弃长尾分布、高分段失分样本、同分异因对与全班逐生得分向量矩阵**；而且 `extractClusterStudentTrace()`（L818）在存在 `nonResultFailed` 时故意省略 `rawTranscriptSnippet`，导致 LLM 看不到上下文推导链。

#### 局限 2：静态硬编码分类体系导致“表面统计 + 泛化标签”（Rigid Taxonomy & Shallow Attribution）
1. **`WRONG_ANSWER_CATEGORIES`（12 类）与 `PHYSICS_COMPETENCY_KEYS`（9 维）为纯高中物理硬编码正则**（`shared/learningAnalyticsTypes.ts:3-59`，`server/learningAnalytics.ts:261-437`）：
   - 无法泛化到平台已落地的多学科底座（`shared/subjectPacks.ts` 9 学科）；
   - 大题只要存在任一非 `result` 得分点未满，L397 就一刀切归入 `core_law_misapplied`（“关键物理规律或约束方程建模受阻”），**直接违反 `teacher-ux-audit` 门禁 2（反大杂烩）**——在 `bba96338`、`b8670dcb` 中该单一兜底桶吞噬大量机理迥异的错误（如质量张冠李戴 vs 能量漏项 vs 几何投影错）。
2. **`classifyFullScoreSolutionApproach` 仅靠 8 条中文正则关键词匹配**（`learningAnalytics.ts:998-1047`）：容易因学生评语或 OCR 中偶现词汇误触发，且无跨步骤路径结构对比能力。

#### 局限 3：结构性盲区——现有架构在数学上根本无法发现的四类深层教学真相
1. **无跨小问联合分布与条件概率建模**：`computeCohortAnalyticsL1()` 在 `template.rubric.subquestions.map(...)` 循环内完全独立地统计每个小问（`learningAnalytics.ts:1639-2096`），**不计算任何 `(subq_i, subq_j)` 或 `(point_i, point_j)` 的共现矩阵、条件失分概率、皮尔逊/Phi 相关性或误差传播检出**。
2. **无同分异因分层发现**：总分直方图与四档比例只输出标量计数，没有按得分向量（score vector）做子群聚类或同分差异对挖掘。
3. **无高分段逆序失分 / 低分段高杠杆提分探测**：除 27% 区分度标量 `D` 外，从未按总分分层切片去审视“高分段错在哪里、低分段已经做对了哪几步”。
4. **缺乏主动证伪与反过度推断机制**：
   - `historyAnnotations.ts:553-674` 的 Stage 2 仅校验集合计数与引用 ID 存在性（`findIssues`），**不检验假设是否被反例推翻、不检测小样本（N=2/4）是否不足以得出规律性结论、也不检测噪声卷（`needs_review`/`low_confidence_review`）污染**；
   - 当全班 N=378 时，`historyAnnotations.ts:661` 把全部 378 份 `samples` 序列化塞进单次 Stage 2 Prompt，极易触发上下文注意力稀释（Lost-in-the-Middle）与超长耗时/失败（实测 `.data/history-annotations/b8670dcb/` 跑完了 493 条逐卷标注却**至今没有产出 `synthesis-*.json`**，印证了大规模批次 Stage 2 脆弱性！）。

#### 局限 4：证据锚定与回溯链路断裂（Broken Evidence Traceability）
1. **L2 文本断言无结构化证据绑定**：`CohortAnalyticsL2Briefing` 的 `commonWeaknesses`、`subquestionInsights`、`lectureScript` 全部为纯自由文本字段（`evidenceSummary: string`、`whyWrong: string`），**后端只做正则洗词（`sanitizeAnalyticsProse`），从未校验 L2 输出中的数字/人数/占比/错式是否真的与真实样本一致**，更无法让教师从某条结论一键下钻到支持该结论的**全部真实学生清单及原卷坐标**。
2. **`evidenceEdition` 写死特定题目且在分班切片时直接消失**：
   - `CohortEvidenceReport.tsx:29` 硬编码 `BUILTIN_SWING_BELT_TEMPLATE_ID = "43de5ef4-e0e6-4f25-aa04-976a52f889ea"` 专属动画跳转；
   - `learningAnalytics.ts:2882-2884` 在任意分班切片视图（`isSubsetSlice === true`）下直接丢弃 `evidenceEdition`（设 `undefined`），导致老师切到某个平行班时深度卷面实证报告整块消失！
3. **跨问/样本级回溯在投影器中丢失真实分数**：`LearningAnalyticsPage.tsx:1920-1932` 在从 `CohortEvidenceReport` 打开图片投屏时，硬编码构造了 `totalScore: 0, subquestionScore: 0, subquestionMaxScore: 0` 的假 `sample` 对象，割裂了实证卡片与真实记录的绑定。

#### 局限 5：逐生诊断单与班级投屏包导出层的教师痛点
1. **逐生诊断单（`server/reports/studentDiagnosisReport.ts:122-151`）完全退化为静态模板套话**：
   - `buildAdviceForLossCategory()` 对全班同类错因学生输出**一字不差的 12 条固定模板建议**（例如所有 `core_law_misapplied` 学生都收到“先画出受力/运动过程分段草图，逐段核对适用物理规律与几何约束条件”），完全未融合单卷真实错式、认知路径分岔点或班级 L2 洞察。
2. **班级错题投屏包（`server/reports/classMisconceptionDeck.ts`）缺乏「同分异因对照」「分层讲评路径」与「反例辨析页」**：仅按 `topWrongClusters` 机械建页，且无 L2 缓存时回退为“本问共有 X 份匿名样本出现该典型偏差，属于某分类”的机器腔兜底句（L353）。
3. **前端信息过载与口径割裂**：
   - `LearningAnalyticsPage.tsx` 存在两套完全不同的渲染分支（有 `evidenceEdition` 走 `CohortEvidenceReport`，无 `evidenceEdition` 走旧 4 章手风琴），体验不统一；
   - 现有 `evidence-edition.json` 仍残留大量违反 `teacher-ux-audit` 门禁 1 的机器/审计黑话（如“逐卷归纳”“这是另一种口径”“不同组可以重叠”“它需要补的是…”，虽有后处理正则打补丁，但根源在于上游数据模型与生成范式未约束）。

---

## 六、 给三套竞争架构（Arch-A / Arch-B / Arch-C）与评测红队（Eval-Redteam）的工程建议

1. **必须解决的核心真问题（决定盲评胜负）**：
   - **穿透平均分**：必须能自动挖出「同分不同错因」隐性分层（如 `bba96338` 6分档 6 路径、`03864664` 4分档 5 路径、`fa8f8055` 3分档 10 路径）；
   - **因果 vs 免疫解耦**：必须区分真正的跨问误差传播（`03864664` `3_2→4` 95.5%、`df43486b` `10-1→10-3` 93.8%）与前错后对的解耦免疫（`bba96338` `(1)→(2)` 29 人免疫、`43de5ef4` `(1)→(2)` 符号未代入不影响后问）；
   - **修复多变量答案聚类碰撞**：严禁沿用 `lastIndexOf("=")`，需按变量槽位或步骤决策向量联合建模；
   - **噪声/小样本诚实弃权**：对 `needs_review` / `low_confidence_review` / 疑似 OCR 误读（如 `5cc49d7f` `45/313`）、拆空迁移样本（`6e4e5525` 181 份旧记录）、以及 N≤4 小样本（`e7fe3910`/`7aa3b28b`/`7aea1db7`）必须具备显式置信度降权或诚实留白能力；
   - **端到端证据锚定**：每条教学结论必须携带可程序化回查的真实 `recordIds`、原文 `quotes` 与精确分母定义，且面向教师的输出 100% 过 `teacher-ux-audit` 四道门禁（零英文枚举/字段名、零机器审计腔、零“它”称呼学生、零大杂烩桶）。
2. **推荐评测分层集（供 `eval-redteam` 参考）**：
   - **核心主力大题**：`bba96338`（N=247，NextGen 满血证据+CoT+多变量答案+2批次）、`43de5ef4`（N=95，高难压轴+大面积留白+跨问传导与免疫）、`b8670dcb`（N=378，大规模 OCR+非单调抢分+3批次）；
   - **核心主力小题/实验**：`fa8f8055`（N=331，多选+作图+估读尾零）、`03864664`（N=74，强跨空因果链+同分异因）、`6e4e5525`（N=332，拆空口径迁移+双班显著差异）；
   - **对抗/红队压力集**：`e7fe3910`（N=4 全满分，测是否造假错因）、`7aea1db7`（N=2，测小样本过度推断）、`ace13df0`（N=4 高重评覆盖，测版本链过滤）、注入噪声/涂改模糊卷（如 `4c24dbb8`、`5cc49d7f`）。
