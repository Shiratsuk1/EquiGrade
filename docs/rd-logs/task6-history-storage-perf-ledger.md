# 任务 6：历史记录存储底层架构与全链路浏览性能攻坚台账

> 本文档记录「历史记录存储底层架构升级（JSON 分片 → SQLite WAL + 轻重分离）与全链路前后端交互性能优化」的完整实证数据、架构演进与 Before/After 验收证据。  
> **隔离只读基线数据路径**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-history-storage-pe-be8fe02c428e25bc\tmp\perf-data-ro`  
> **基准工作副本路径**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-history-storage-pe-be8fe02c428e25bc\tmp\perf-baseline-run`  
> **原始采集脚本与数据产物**：`tmp/profile-data-audit.mjs`、`tmp/audit-result.json`、`tmp/profile-baseline.ts`、`tmp/backend-profile-result.json`、`tmp/profile-electron-e2e.mjs`、`tmp/electron-e2e-baseline.json`（均位于 `tmp/` 隔离目录，不入 Git）。

---

## 第 1 章：改造前全链路实机 Profiling 基线报告

### 1.1 测试环境与隔离数据集规模核验

- **运行时环境**：Windows 11 x64，Node.js `v24.22.1`，npm `11.19.1`，Electron `43.3.0`，工作区窗口内容区 `1546 × 923` DIP（系统缩放 `1.25` / `120 DPI`）。
- **主仓安全隔离**：主仓 `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\.data` 全程零写入；全部数据通过 `robocopy` 只读复制到 `tmp/perf-data-ro`，并拷贝独立工作副本 `tmp/perf-baseline-run` 执行后端写压测与真实 Electron 实测。

#### 数据集宏观规模（`tmp/perf-data-ro`）

| 维度 | 实测值 | 说明 |
|---|---:|---|
| 模板总数 | **19** | 18 个普通分片模板 + 1 个内置测试夹具模板（`00000000-0000-4000-8000-000000000001`） |
| 历史记录总数 | **1,895 份** | **1,892 份** 位于 `history-records/*.json`（18 个分片） + **3 份** 位于 `history.json` 内置模板内联数组 |
| 有效当前版本 / 重评旧版 | **1,875 / 20 份** | 20 份被 `previousResultId` 链替代的历史旧版 |
| `history.json` 体积 | **237.67 KB** | 243,376 bytes |
| `history-records/` 分片总磁盘体积 | **152.172 MB** | 159,563,433 bytes（18 个分片文件） |
| 格式化空白浪费（Pretty-Print） | **34.54 MB** | 13 个分片为 2-space 缩进格式，5 个为紧凑单行；紧凑序列化后全库记录为 **117.665 MB**（123,381,063 bytes） |
| `history-assets/` 原图资产 | **604.31 MB** | 4,310 个图片文件 |
| `history-annotations/` 标注 | **0.57 MB** | 601 个文件 |
| `history-backups/` 备份 | **27.37 MB** | 6 个文件 |
| 含 `modelCalls` / `rubricSnapshot` / `artifacts` / `ocrAudit.rawJsonl` 记录数 | **1,878 / 1,878 / 1,878 / 473 份** | 99.1% 的记录携带完整 `modelCalls`、`rubricSnapshot` 与 `artifacts` |

#### 分片体积分布 Top 5（共 18 个分片文件）

| 排名 | 模板 ID（分片文件） | 模板标题 | 题型 | 磁盘体积 (MB) | 记录数 | 单条均值 (KB) | `modelCalls` (MB) | `ocrAudit` / `rawJsonl` (MB) | `rubricSnapshot` (MB) |
|---:|---|---|---|---:|---:|---:|---:|---:|---:|
| 1 | `b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb.json` | 高一物理试题 | `large` | **36.986** | 379 | 99.93 | 16.149 | 1.237 / 0.682 | 1.616 |
| 2 | `fa8f8055-aec7-4ec7-956e-9bb2be632cf8.json` | 探究弹簧弹力与形变量的关系实验题 | `small` | **35.136** | 333 | 108.05 | 19.275 | 0 / 0 | 1.441 |
| 3 | `6e4e5525-1da2-4e42-a7d4-1aea3828b86b.json` | 研究平抛物体运动实验 | `small` | **25.539** | 338 | 77.37 | 14.574 | 0 / 0 | 0.766 |
| 4 | `bba96338-43a7-40a0-8e1f-74d7e46793fa.json` | 16.板块模型与弹性正碰综合问题 | `large` | **19.546** | 247 | 81.03 | 10.745 | 0 / 0 | 2.631 |
| 5 | `43de5ef4-e0e6-4f25-aa04-976a52f889ea.json` | 高三物理解答题：悬绳摆动、传送带传动与平抛落圆弧综合问题 | `large` | **9.702** | 99 | 100.35 | 3.775 | 0.246 / 0.134 | 0.597 |
| 6–18 | 其余 13 个分片（含 3 个 0 记录空分片） | 光电效应、第 11 题、理想气体等 | 混合 | **25.263** | 496 | 52.15 | 12.964 | 0.001 / 0 | 1.207 |

> Top 4 大分片合计 **117.207 MB**，占全库分片磁盘体积的 **77.02%**；单条最大记录 `a7585133-94d0-40b1-9fd4-f1eb38be299c` 达 **181.65 KB**（其中 `modelCalls` 独占 **148.89 KB / 81.96%**）。

#### 单条记录字段体积占比拆解（按紧凑 JSON 序列化字节口径）

| 字段 | 全库 1,895 条体积 (MB) | 占全库紧凑记录比 (%) | 最大分片 `b8670dcb` (379 条) 体积 (MB) | 占最大分片比 (%) | 备注与细分结构 |
|---|---:|---:|---:|---:|---|
| **`modelCalls`（合计）** | **77.482** | **65.85%** | **16.149** | **62.40%** | 绝对第一体积来源；列表与首屏详情均不需要 |
| ↳ `details.request.userPrompt` | 20.643 | 17.54% | — | — | 每次调用完整用户 Prompt |
| ↳ `details.request.systemPrompt` | 18.518 | 15.74% | — | — | 高度重复的固定系统 Prompt |
| ↳ `details.request.responseFormat` | 8.283 | 7.04% | — | — | 高度重复的 JSON Schema 定义 |
| ↳ `details.request.images` | 1.886 | 1.60% | — | — | 请求图片元数据 |
| ↳ `details.response.raw` | 11.882 | 10.10% | — | — | 原始返回报文（内含重复 `reasoningContent` 0.422 MB） |
| ↳ `details.response.content` | 8.850 | 7.52% | — | — | 提取后的模型输出（与 `raw` 高度重复） |
| ↳ `details.response.reasoningContent` | **0.427** | **0.36%** | 0.000 | 0.00% | 527 次调用含显式思考链（另在 `raw` 中重复存储 0.422 MB） |
| **`result.subquestions`** | **9.107** | **7.74%** | **2.004** | **7.74%** | 逐小问/逐评分点判定与依据 |
| **`rubricSnapshot`** | **8.258** | **7.02%** | **1.616** | **6.25%** | 每条记录重复嵌入整份模板评分标准（1,878 份几乎完全相同的拷贝） |
| **`artifacts`** | **4.630** | **3.93%** | **1.021** | **3.95%** | 局部切图与过程产物清单 |
| **`result.teacherCommentary`** | **3.947** | **3.35%** | **1.299** | **5.02%** | 教师风格讲评文本 |
| **`result.smallQuestionAudit`** | **3.157** | **2.68%** | 0.000 | 0.00% | 小题分步审验日志 |
| **`result.nextgenAudit`** | **2.822** | **2.40%** | — | — | 大题新引擎审验明细 |
| **`result.evidence`** | **1.926** | **1.64%** | **0.819** | **3.16%** | OCR 行级定位与证据 |
| **`result.ocrAudit`（合计）** | **1.484** | **1.26%** | **1.237** | **4.78%** | 集中于含 PaddleOCR 的大题分片 |
| ↳ `ocrAudit.rawJsonl` | **0.816** | **0.69%** | **0.682** | **2.63%** | 473 份大题记录携带，仅重判回放需要 |
| ↳ `ocrAudit` 其余字段（`markdownText`/`layoutBlocks` 等） | 0.668 | 0.57% | 0.556 | 2.15% | 含 `markdownText` 与版面框 |
| **`result.ocrTranscription`** | 0.886 | 0.75% | — | — | 转录文本 |
| **`answerImage`** | 0.721 | 0.61% | 0.145 | 0.56% | 原图路径与 SHA-256 |
| **其余 `result` 与记录元字段** | 2.345 | 1.99% | 1.589 | 6.15% | `imagePreprocessAudit`(0.50 MB)、`directVisualReviewAudit`(0.35 MB)、`sourceContext`(0.32 MB)、`siteSubmission`(0.16 MB)、`humanReview`(0.01 MB) 等 |
| **合计（紧凑 JSON）** | **117.665** | **100.00%** | **25.880** | **100.00%** | 另加磁盘 2-space pretty-print 缩进 34.54 MB → 磁盘总计 152.172 MB |

#### 关键附加发现：列表摘要快照 `/api/history-records?limit=0&summary=true` 载荷拆解（16.419 MB）

实测 `getHistoryRecordsSnapshot(0, true)` 返回 **1,895 行**、总计 **17,216,658 bytes（16.419 MB）**，其内部构成为：
- **每行重复 `structuredClone(template.rubric)`**：**8.405 MB（51.19%）** —— 仅因 `server/historyStore.ts:1754` 在每条记录行内重复附加完整 `rubric`，凭空制造超过一半的传输与反序列化开销；
- **`record.artifacts` 全数组**：**2.916 MB（17.76%）** —— 列表页仅读取 `record.artifacts.length`；
- **`record.result.subquestions` 精简结构**：**2.551 MB（15.54%）**；
- **其余摘要字段与行元数据**：**2.547 MB（15.51%）**（含 `answerImage` 0.475 MB、`otherRec` 1.703 MB、行元数据 0.328 MB）。

---

### 1.2 后端存储层全链路 Profiling 基线（`tmp/perf-baseline-run`）

测试脚本 `tmp/profile-baseline.ts` 在不修改任何业务源码前提下：
- **冷启动测试**：每个接口启动 3 次独立全新 Node/`tsx` 子进程测量首调耗时、序列化耗时、响应体积与 `JSON.parse` 统计；
- **热态测试**：在同一常驻进程内预热后循环 10–20 次，统计 `p50 / p95 / p99`、均摊 `JSON.parse` 次数与内存峰值。

#### 冷启动 vs 热态接口耗时与响应体积对照表

| 后端函数 / 对应路由 | 态 | 样本数 | 耗时 p50 (ms) | 耗时 p95 (ms) | 耗时 p99 (ms) | 序列化 p50 (ms) | 响应体积 | 单次 `JSON.parse` 次数 / 解析量 | 备忘（RSS / heapUsed） |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| `listTemplates()` (`GET /api/templates`) | 冷 | 3 | **413.53** | 416.38 | 416.38 | 0.03 | 6.13 KB | **14 次 / 98.23 MB** | 417.0 / 312.9 MB（13 分片 mtime 失配回退全解析） |
| `listTemplates()` | 热 | 20 | **1.53** | 1.87 | 1.94 | 0.01 | 6.13 KB | 0 次 / 0 MB | 命中 `shardCaches`（`size=13 ≤ 16`） |
| `getHistoryRevision()` (`GET /api/history-revision`) | 冷 | 3 | **5.68** | 5.80 | 5.80 | 0.00 | 2.88 KB | 1 次 / 0.21 MB | 71.1 / 13.2 MB（但调用 `getShardCache` 18 次会触发 LRU 驱逐！） |
| `getHistoryRevision()` | 热 | 20 | **1.21** | 1.59 | 1.83 | 0.00 | 2.88 KB | 0 次 / 0 MB | 仅 `stat` 18 次，但每次循环仍清空/驱逐 LRU 中 2 个最老热分片 |
| `getHistoryRecordsSnapshot(0, true)` (`?limit=0&summary=true`) | 冷 | 3 | **670.55** | 721.00 | 721.00 | 34.65 | **16.419 MB** | **19 次 / 122.07 MB** | 342.8 / 244.3 MB |
| `getHistoryRecordsSnapshot(0, true)` | **热** | 10 | **666.01** | **766.36** | **766.36** | **42.61** | **16.419 MB** | **18 次 / 121.87 MB** | **热态零加速！100% LRU 击穿！** |
| `getHistoryRecordsSnapshot(200, true)` (`?limit=200&summary=true`) | 冷 | 3 | **530.83** | 532.60 | 532.60 | 2.85 | 1.323 MB | **19 次 / 122.07 MB** | 548.9 / 436.3 MB |
| `getHistoryRecordsSnapshot(200, true)` | **热** | 10 | **573.50** | **685.99** | **685.99** | 2.89 | 1.323 MB | **18 次 / 121.87 MB** | **仅取 200 条仍全量解析 121.87 MB！** |
| `getHistoryRecordsSnapshot(1, false, bigRecordId)` (`?recordId=...`) | 冷 | 3 | **556.16** | 565.95 | 565.95 | 0.09 | 32.06 KB | **19 次 / 122.07 MB** | 545.5 / 428.7 MB |
| `getHistoryRecordsSnapshot(1, false, bigRecordId)` | **热** | 10 | **573.84** | **741.10** | **741.10** | 0.09 | 32.06 KB | **18 次 / 121.87 MB** | **查 1 条 32 KB 记录竟每次全库重解析 121.87 MB！** |
| `findGradingRecord(bigRecordId)`（未接路由） | 冷 | 3 | **302.84** | 314.68 | 314.68 | 0.09 | 29.16 KB | 12 次 / 68.23 MB | 冷内存索引顺序扫描至第 11 个分片命中 |
| `findGradingRecord(bigRecordId)` | 热 | 20 | **0.40** | 0.55 | 0.56 | 0.06 | 29.16 KB | **0 次 / 0 MB** | 命中内存索引+热分片，**比 `getHistoryRecordsSnapshot(1)` 快 1,434 倍** |
| `findGradingRecord`（跨 3 模板随机） | 热 | 15 | **0.36** | 0.62 | 0.62 | 0.06 | 29.16 KB | 0 次 / 0 MB | 仅当无全库扫描驱逐 LRU 时有效 |
| `getTemplate(b8670dcb)`（37 MB 大模板） | 冷 | 3 | **166.30** | 170.90 | 170.90 | 20.95 | **9.688 MB** | 2 次 / 31.73 MB | 306.3 / 214.5 MB（返回全部 379 条完整记录，仅去 `modelCalls`） |
| `getTemplate(b8670dcb)` | 热 | 10 | **44.53** | 52.33 | 52.33 | **22.54** | **9.688 MB** | 0 次 / 0 MB | 每次热调用仍消耗 ~67 ms 于 `structuredClone` + 序列化 9.69 MB |
| `getGradingRecordModelCalls(bigRecordId)` | 冷 | 3 | **276.00** | 282.50 | 282.50 | 0.12 | 45.07 KB | 12 次 / 68.23 MB | 冷索引扫描 11 分片 |
| `getGradingRecordModelCalls(bigRecordId)` | 热 | 20 | **0.29** | 0.41 | 0.44 | 0.08 | 45.07 KB | 0 次 / 0 MB | — |

#### `SHARD_CACHE_LRU_LIMIT = 16` 颠簸实证（Belady 顺序扫描 100% 失效率）

由于业务存在 **18 个分片模板**，严格大于 `SHARD_CACHE_LRU_LIMIT = 16`（`server/historyStore.ts:264`），当 `readDatabaseSnapshot()` 按固定顺序线性遍历全部 18 个分片时，每次循环结束时 LRU 中仅留存第 `3..18` 号分片（第 `1, 2` 号已被驱逐）；下一次调用从第 `1` 号开始读取时，每读入 1 个分片恰好驱逐即将被访问的下下个分片，导致 **100% 缓存失效（18/18 全部从磁盘重读并 `JSON.parse`）**：

| 验证场景 | 连续调用序列 | 每次耗时 (ms) | 每次 `JSON.parse` 次数 | 每次解析字节 (MB) | 累计解析量 |
|---|---|---:|---:|---:|---:|
| 连续 5 次 `getHistoryRecordsSnapshot(0, true)` | Call #1（承接前序热态） | 367.40 | 15 | 64.28 | — |
| | Call #2 ~ #5（稳态颠簸） | **617.2 / 643.8 / 572.4 / 642.7** | **18 / 18 / 18 / 18** | **121.87 × 4** | **551.76 MB**（5 次） |
| 连续 10 次同模板切换 `getHistoryRecordsSnapshot(1, false, id)` | Switch #1 ~ #10（同属 37 MB 大模板） | **483.02 ~ 531.42**（均值 **513.33**） | **恒为 18 次/次** | **恒为 121.87 MB/次** | **1,218.70 MB（1.22 GB）** |

> 更严重的是：`GET /api/history-records?recordId=<id>`（`server/index.ts:735`）并未调用 O(1) 的 `findGradingRecord()`，而是调用了 `getHistoryRecordsSnapshot(1, false, recordId)`，导致**每一次点开或切换单条批改记录都触发 18 次全库 `JSON.parse`（121.87 MB）**！

#### 单条写入/更新耗时与磁盘写放大实测

| 写操作 | 目标分片 | 样本数 | 耗时 p50 (ms) | 耗时 p95 (ms) | 耗时 max (ms) | 单次主分片写盘 | 索引写盘 | 异步镜像备份写盘 | 总写放大 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `updateHistoryRecordHumanReview` | 37 MB 最大分片 `b8670dcb`（379 条） | 8 | **218.40** | **265.07** | 265.07 | **25.88 MB**（27,137,451 B） | 237.8 KB | **25.88 MB**（合并防抖） | **~52 MB / 次**（改约 100 B 字段，写放大 **>500,000×**） |
| `updateHistoryRecordSiteSubmission` | 37 MB 最大分片 `b8670dcb`（379 条） | 8 | **213.96** | **264.48** | 264.48 | **25.88 MB**（27,137,642 B） | 237.8 KB | **25.88 MB**（合并防抖） | **~52 MB / 次** |
| `updateHistoryRecordHumanReview`（对照） | 小分片 `7aea1db7`（2 条） | 8 | **10.34** | 11.52 | 11.52 | 71.97 KB | 237.8 KB | 71.97 KB | 382 KB / 次 |

#### Node 进程内存峰值（后端压测进程）

- **单进程压测峰值**：`peakRss` = **1,803.39 MB（1.80 GB）**，`peakHeapUsed` = **1,619.38 MB（1.62 GB）**；
- **冷启动单次全库快照后常驻**：`RSS` = **338.88–548.88 MB**，`heapUsed` = **244.13–436.31 MB**（仅原始 JSON 152 MB，经 V8 对象展开 + 1,895 次 `structuredClone` + LRU 反复重建瞬时堆暴涨 10×）。

---

### 1.3 真实 Electron 应用端到端实测（`ui:inspect --session perf-baseline`）

- **启动命令**：`npm run ui:inspect -- start --session perf-baseline --data-dir "C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-history-storage-pe-be8fe02c428e25bc\tmp\perf-baseline-run"`（验毕已执行 `npm run ui:inspect -- stop --session perf-baseline` 释放进程）。
- **测量方法论说明**：实测发现 Electron `show: false` 隐藏窗口在 Chromium 后台节流策略下会将 `requestAnimationFrame` 降频至 **1 Hz（1,000 ms/帧）**。若直接以双 `rAF` 计耗时，会混入 1,000–2,000 ms 人工定时器等待。因此本次 E2E 指标以「点击/路由触发 → 目标 DOM 稳定呈现 + 同步 `document.body.offsetHeight` 强制布局回流完成」计时（完整包含网络、JSON 解析、React reconcile、DOM 挂载与样式布局计算），并同步挂接 `PerformanceObserver('longtask')` 与 `window.fetch` 探针采集精确 HTTP 载荷字节数与主线程阻塞时长；截图前额外等待隐藏合成器提交帧以确保画面稳定。

#### 三大用户场景实测汇总表

| 场景与子项 | 样本数 | E2E / 详情就绪 p50 (ms) | p95 (ms) | max (ms) | 含图稳定 p50 / p95 (ms) | 单次交互 HTTP 载荷 | Long Task 次数 / 最长阻塞 | 关键现象实证 |
|---|---:|---:|---:|---:|---:|---:|---|---|
| **场景 A1：冷进入 `/history`** | 1 | **760.2** | 760.2 | 760.2 | — | **16.425 MB** | 1 次 / **71 ms** | `limit=0&summary=true` 567.8 ms + `/api/templates` 220.5 ms；StrictMode 触发首对请求 13 ms 中止但后端仍并发执行 |
| **场景 A2：热重进 `/history`**（`/` → `/history`） | 5 | **1,235.8** | **1,600.6** | 1,600.6 | — | **16.425 MB × 每次** | 1 次 / **58 ms** | 组件卸载即丢弃状态，每次重进全量重下 16.42 MB 且与被中止请求在后端争抢 LRU=16，API 耗时飙至 **537.6–1,482.9 ms** |
| **场景 A3：页内切换模板卡片**（含 37 MB/35 MB/25.5 MB/19.5 MB/全库） | 5 | **49.2** | **53.6** | 53.6 | — | 0 MB | 0 次 / 0 ms | 纯前端内存筛选 1,895 行（代价是进页已付出 16.42 MB 与 >1s 加载） |
| **场景 B1：首次进入 37 MB 大模板详情**（`05527cb1...`） | 1 | **863.8** | 863.8 | 863.8 | **923.8** | **16.494 MB** | 1 次 / **160 ms** | 挂载即发 3 路请求：`limit=0&summary=true`(**930.3 ms / 16.42 MB**) + `recordId=...`(**682.9 ms / 32.1 KB**) + `model-calls`(**179.4 ms / 45.1 KB**)；DOM 达 **9,992 节点** |
| **场景 B2：37 MB 大模板内热切第 2 份**（`a62608b5...`） | 1 | **239.5** | 239.5 | 239.5 | **317.2** | 85.3 KB | 0 次 / 0 ms | `sawLoading=true` 整页白屏闪烁；`recordId` 155.0 ms + `model-calls` 67.6 ms；DOM 达 **10,817 节点** |
| **场景 C1：37 MB 同模板连续相邻切换** | 6 | **329.4** | **355.0** | 355.0 | **354.3 / 433.5** | 61.5–88.1 KB / 次 | 1 次 / **61 ms** | **6/6（100%）触发 `<DesktopLoading>` 整页卸载闪烁**；`recordId` 204.8–291.6 ms + `model-calls` 32.7–56.8 ms；DOM **6,856–15,006 节点** |
| **场景 C2：跨 Top 5 模板连续切换**（37→35→25.5→19.5→9.7→37 MB） | 5 | **552.4** | **584.7** | 584.7 | **577.2 / 617.7** | 32.5–110.8 KB / 次 | 1 次 / **67 ms** | **5/5（100%）触发整页加载闪烁**；`recordId` 达 **424.5–506.2 ms**（全库 LRU 颠簸）；板块模型 DOM 高达 **16,045 节点** |
| **场景 C 合并：11 次高频连切总计**（C1+C2） | 11 | **342.9** | **584.7** | 584.7 | **396.5 / 617.7** | — | 2 次 / **67 ms** | 11/11 全部闪屏，零预取、零图片缓存、每次强拉 `model-calls` |
| **场景 C3a：详情返回 `/history` 列表** | 3 | **708.7** | **751.1** | 751.1 | — | **16.425 MB × 每次** | 1 次 / **52 ms** | 每次返回均重建组件并重拉 16.42 MB |
| **场景 C3b：从列表再次进入 37 MB 详情** | 3 | **1,099.0** | **1,118.1** | 1,118.1 | **1,109.9 / 1,148.0** | **16.501 MB × 每次** | 0 次 / 0 ms | 每次重新挂载 `RecordPage` 均再次重拉 16.42 MB `recordOrder` + 926–1,079 ms `recordId`！ |
| **场景 C4：展开完整报告与模型调用详情**（`<details class="teacher-technical-audit">`） | 1 | **181.1**（同步展开回流） | 181.1 | 181.1 | — | 0 MB（进页已预拉） | 1 次 / **191 ms** | `domBefore === domAfter === 6,608`，证实折叠态早已预挂载全部 `<ResultDetail>` + `<ModelCallHistory>`，展开瞬间触发 **191 ms 主线程卡顿** |

#### 真实 Electron + API 全进程树内存占用实测

| 观测阶段 | API 进程树 WorkingSet / Private (MB) | Electron 5 进程树 WorkingSet / Private (MB) | 渲染进程 JS Heap Used (MB) | 合计 Private 内存 (MB) |
|---|---:|---:|---:|---:|
| 初始工作台 `/`（壳已拉全库算角标） | 885.04 / 887.26 | 721.54 / 662.88 | — | **1,550.14** |
| 冷进入 `/history` 后 | 1,064.80 / 1,073.27 | 795.77 / 859.02 | 99.55（热复进峰值 **141.31**） | **1,932.29** |
| 首次进入 37 MB 详情后（峰值） | **1,537.61 / 1,563.86** | **972.29 / 1,103.07** | 85.34 | **2,666.93（2.67 GB）** |
| 全部场景 C 压测结束后 | 1,347.27 / 1,366.21 | 1,033.83 / 919.20 | 111.21 | **2,285.41** |

#### 基线实机截图清单（均经人工读图核验，非加载中伪稳态）

1. `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\5173c304-d2db-41b7-b288-1025197f2a30\baseline-history-list.png` — 批改记录全库列表页（1,875 有效答卷 / 12 主力批次 / 顶部角标 20）。
2. `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\5173c304-d2db-41b7-b288-1025197f2a30\baseline-history-big-template.png` — 切换至 37 MB 最大分片「高一物理试题」（376 份有效 / 均分 4.57/10 / 逐问得分条）。
3. `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\5173c304-d2db-41b7-b288-1025197f2a30\baseline-detail-big-template.png` — 37 MB 大模板详情首屏（`05527cb1...`，原图 + AI 判分依据 + 切图切换条）。
4. `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\5173c304-d2db-41b7-b288-1025197f2a30\baseline-detail-expanded-audit.png` — 展开「完整报告与调用记录」折叠区（含 KaTeX 公式、模型调用与证据切图）。

---

### 1.4 瓶颈优先级排序与根因量化证据

| 优先级 | 瓶颈定性 | 精确代码定位 | 实测量化证据 | 对应改造方向 |
|---:|---|---|---|---|
| **P0-1** | **全库扫描 + `SHARD_CACHE_LRU_LIMIT=16` 100% 颠簸** | `server/historyStore.ts:264, 567-598, 1767-1771`；`server/index.ts:735` | 18 分片 > LRU 16 触发 Belady 顺序扫描 100% 失效率；单条详情 `GET /api/history-records?recordId=...` 与列表接口每次均强制全量重解析 **18 次 / 121.87 MB**，热态 p50 **573.84–666.01 ms**，API 进程树峰值 Private **1.56 GB** | 迁移至 SQLite WAL 主存储，索引 O(1) 直查，彻底消灭整分片 `JSON.parse` 与 LRU 颠簸 |
| **P0-2** | **全库 16.42 MB 摘要被 3 处重复拉取且每行重复克隆 `rubric`** | `server/historyStore.ts:1754`；`src/DesktopApp.tsx:4375, 5583, 7125` | `summary=true` 载荷 **16.419 MB**（其中重复 `rubric` 占 **8.405 MB / 51.19%**、`artifacts` 占 **2.916 MB / 17.76%**）；导航角标、列表挂载、详情挂载各独立拉取，返回再进一次交互重复下载 **32.9 MB**，耗时 **1.8 秒+** | 后端新增 `/api/history-overview` + `dedupeRubrics=1` + 预投影摘要列；前端建设 revision-aware 共享历史服务，消灭组件卸载重拉 |
| **P0-3** | **冷热数据混存导致 77.5 MB `modelCalls` 拖垮读/写与内存** | `server/historyStore.ts:639-644, 1801-1884` | `modelCalls` 占全库紧凑 JSON **65.85%（77.48 MB）**；改 100 B 人工复核/站点提交需序列化重写整个 **25.88 MB** 分片 + **25.88 MB** 异步备份（写放大 >500,000×，p50 **213.96–218.40 ms**） | SQLite 拆表物理隔离 `record_heavy_payloads`（`model_calls_json` / `ocr_raw_jsonl` / 重型审计）与 `rubric_snapshots` 去重表，实现单行微秒级 UPDATE |
| **P0-4** | **详情切换零缓存、整页白屏闪烁、零预取与强拉 `model-calls`** | `src/DesktopApp.tsx:5608-5630, 5706`；`src/recordDetailCache.ts:68-110` | 连切 11 份 100% 出现 `<DesktopLoading>` 闪烁，含图稳定 p50 **354.3 ms**（同模板）/ **577.2 ms**（跨模板）；每次切页无条件串行预拉 `model-calls`（25–71 KB） | 接入升级版 SWR `RecordDetailCache` + 相邻记录预取 + 原图解码 LRU + 按需懒拉 `model-calls`/`audit-detail` |
| **P0-5** | **折叠面板预挂载 6,600–16,000 DOM 节点引发主线程 Long Task** | `src/DesktopApp.tsx:5738-5759`；`src/HumanReviewPanel.tsx:1089-1118` | 单条详情首屏 DOM 高达 **6,608–16,045 节点**（折叠态即挂载完整 `<ResultDetail>`/`<ModelCallHistory>` 与大量 KaTeX 公式），进页 Long Task 达 **160 ms**，展开回流触发 **191 ms** Long Task | `<details>` 改为真实按需懒挂载（未展开不挂载重型子树），配合 `React.memo` 隔离高频刷新 |
| **P0-6** | **模板详情接口无轻量模式（9.69 MB 载荷）与冷 `listTemplates` 回退** | `server/historyStore.ts:1507-1533, 1650-1662`；`src/DesktopApp.tsx:3976, 4175` | `getTemplate(b8670dcb)` 每次返回 **9.688 MB**（热态仍耗时 ~67 ms）；文件 mtime 失配时冷 `listTemplates()` 退化至 **413.53 ms / 98.23 MB** 解析 | 支持 `GET /api/templates/:id?includeRecords=0`（~8 KB），SQLite 元数据表 O(1) 返回模板列表 |

---

## 第 2 章：架构选型论证与核心设计（SQLite WAL + 冷热拆表 + SWR 预取）

基于第 1 章 19 模板 / 1,895 份真实记录（152.17 MB JSON 分片）的定量基线与根因排序，本轮放弃“调大 JSON LRU 上限”的治标方案，全面实施**底层存储重构 + API 轻重分离 + 前端零闪烁渲染**三位一体架构升级：

### 2.1 存储层选型：Node.js 原生 `node:sqlite` WAL + 冷热物理拆表
- **零原生插件编译风险**：实证核验系统 Node `v24.22.1` 与 Electron 43（`ELECTRON_RUN_AS_NODE=1`, Node `v24.18.1`）均原生内置 `node:sqlite`（`DatabaseSync` / `StatementSync` / `backup`），无需 `better-sqlite3` 等 C++ 原生编译依赖，打包风险为零。
- **PRAGMA 与 Windows 句柄安全**：启用 `journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=5000`、`foreign_keys=ON`、`temp_store=MEMORY`、`cache_size=-32000`、`wal_autocheckpoint=1000`；Windows 下主动禁用 `mmap_size` 防止文件映射句柄锁死导致坏库隔离或临时目录清理报 `EBUSY/EPERM`，超长路径（`>= 240`）自动补齐 `\\?\` 扩展前缀；导出 `closeHistoryStore()` 供优雅退出与单测 `finally` 释放句柄。
- **五表冷热物理隔离 Schema（`server/historySqliteStore.ts`、`server/historyPayloadCodec.ts`）**：
  1. `history_meta`：存储 `schema_version=1`、`db_epoch`、原子递增 `revision`（与 `PRAGMA data_version` 组合为 `sqlite:<epoch>:<rev>:<data_version>`，实现 < 0.02 ms 的 O(1) 版本感知与外部直改库自动刷新）。
  2. `rubric_snapshots`：按 SHA-256 哈希去重存储评分标准快照（1,878 份 / 8.26 MB 压缩为 **16 行 / ~70 KB**，100% 字节无损还原）。
  3. `templates`：模板元数据与 `grading_count`/`record_count` 索引。
  4. `records`：热表保存主键/索引列、单调 `seq`（保证同毫秒顺序与原 JSON 头插 100% 一致）、`artifact_count`、`has_cached_ocr_replay`、`has_heavy_audit`、预投影 `summary_result_json`（免解析详情）与首屏 `detail_result_json`（仅剥离重型冷字段）。
  5. `record_heavy_payloads`：冷表物理隔离 **77.48 MB `modelCalls`**、`ocrAudit.rawJsonl`/`markdownText` 与 `responsesAgentAudit.*.rawResponse`，列表/学情/首屏详情零碰冷表，彻底消除 >500,000× 单条更新写放大。
- **原子无损自动迁移与双路径坏库自愈（`server/historyMigration.ts`）**：
  - 首次打开检测无 `history.sqlite` 且存在旧版 `history.json`（兼容分片版/旧单体版/混合版及 `questionType` 回填 `"large"`）时，写入临时库 `history.sqlite.mig-*` 单事务倒序写入分配递增 `seq` + `PRAGMA quick_check(1)` + 逐模板计数校验后原子晋升；**原 `history.json` 与 `history-records/*.json` 原地只读保留、字节级零修改**。
  - 写路径遇坏库严格中止（拒绝覆盖损坏字节）；显式恢复或读路径自愈先将损坏文件（含 `-wal`/`-shm`）隔离至 `history-quarantine/`，优先从 `node:sqlite` 在线热备 `history-backups/history.sqlite.bak` 恢复，次选从原地只读保留的旧版 JSON 无损重建。

### 2.2 HTTP API 契约演进（100% 向后兼容）
- `GET /api/history-revision`：O(1) 返回 SQLite `revision`（62 B）。
- `GET /api/history-overview`（新增）：按 `revision` 缓存返回 `{ revision, totalRecords, effectiveRecords, pendingReviewCount, completedCount, failedCount, templateCount }`（187 B），彻底取代 `DesktopApp` 壳反复拉取 16.42 MB 全库计算导航角标。
- `GET /api/history-records`：
  - `?recordId=<id>&light=1`：O(1) 索引直查，首屏详情将 `ocrAudit.rawJsonl`/`markdownText` 置 `""`（保持 `PaddleOcrAudit` 必填字符串契约不崩）并附 `hasCachedOcrReplay`/`hasHeavyAudit`；不传 `light=1` 及 `getRegradeContext()` 默认完整还原冷表字段。
  - `?limit=0&summary=true&dedupeRubrics=1`：顶层字典返回 `rubricsByTemplateId`、行内省略重复 `rubric` 与 2.92 MB `artifacts` 数组（改传 `artifactCount`），并辅以同 `revision` 预序列化缓存透传（载荷从 16.42 MB 降至 **5.24 MB / -68.1%**）。另支持 `?templateId=` 与 `?offset=`。
- `GET /api/history-records/:id/model-calls`：冷表 `LEFT JOIN` 零解析直透传 JSON，严分“记录不存在 → 404”与“无调用 → 200 `[]`”。
- `GET /api/history-records/:id/audit-detail`（新增）：展开技术审计时按需回填完整 `ocrAudit` 与 `responsesAgentRawResponses`。
- `GET /api/templates/:id?includeRecords=0|summary|1`：`includeRecords=0` 返回 `records: []` + `recordCount`（5.19 KB 替代 9.69 MB）。

### 2.3 前端渲染与切换架构升级（零闪烁、SWR、真懒挂载）
- **0ms SWR 缓存 + 相邻预取 + 解码图片 LRU（`src/recordDetailCache.ts`、`src/answerImage.ts`）**：命中缓存且原图在 64 张解码 LRU 内时 0ms 同步渲染并后台静默校验 `revision`（变更原地刷新，已删安全报错）；未命中时单 RTT `load()` 合并在途预取；`RecordPage` 切页取消 `setRecord(null)` 清屏与阻塞合成器的 `startViewTransition`，自动预取 `[next, previous, next+2, nextPendingReview]`。
- **共享 revision-aware 历史服务与派生索引复用（`src/historyRecordsService.ts`、`src/useVirtualHistoryList.ts`）**：`HistoryPage` 与 `RecordPage` 跨路由复用同一份 `revision` 缓存及 `getOrComputeHistoryDerived`（按 `templateId` 预分桶、默认 `time_desc` 免重排）；返列表仅查 62 B `/api/history-revision`；超 80 行启用虚拟窗口渲染；行悬停静默预取详情。
- **折叠态真懒挂载 + `React.memo` 隔离（`src/DesktopApp.tsx`、`src/HumanReviewPanel.tsx`、`src/App.tsx`）**：`<details class="teacher-technical-audit">` 与 `<details class="ai-subq-fold">` 折叠态不再预挂载重型 `<ResultDetail>`/`<ModelCallHistory>` 与大量 KaTeX 公式（首屏 DOM 从 6,608–16,045 降至 **258–912 节点**），展开时按请求代次 + `AbortController` 隔离拉取 `/model-calls` 与 `/audit-detail`。

---

## 第 3 章：1,895 份真实数据无损迁移、并发读写与坏库自愈验收证据

独立验收脚本 `tmp/verify-zero-loss-and-stress.ts`（完整原始报告 `tmp/verify-zero-loss-and-stress.json`）在全新隔离副本 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-history-storage-pe-be8fe02c428e25bc\tmp\perf-after-verify` 上执行全量逐字段审验：

| 审计维度 | 实测检验结果 | 判定 |
|---|---|---|
| 首次自动冷迁移耗时 / 目标库体积 | **1,259.55 ms** / `history.sqlite` **117.57 MB**（`journal_mode=wal`，`rubric_snapshots` 去重为 **16 行**） | PASS |
| SQLite 底层完整性 | `PRAGMA integrity_check = ok`；`PRAGMA quick_check = ok` | PASS |
| 原 JSON 安全只读保留 | `history.json` 与全部 18 个 `history-records/*.json` 对比 `tmp/perf-data-ro` **SHA-256 100% 字节级未改动** | PASS |
| 逐条全字段 `deepStrictEqual` 一致性 | 19 模板 / **1,895 条记录**（模板内顺序 100% 保真）/ **7,569 条 `modelCalls`**（含 **527 条 `reasoningContent`**）/ **473 条 `ocrAudit.rawJsonl`** / **21 条 `previousResultId` 链** / **21,074 份 `artifacts`** / **507 条 `humanReview`** / **506 条 `siteSubmission`** / **1,878 份 `rubricSnapshot`** 全部 0 差异 | PASS |
| 轻重分离与消费方契约 | `light=1` 返回 `ocrAudit.rawJsonl === ""` & `hasCachedOcrReplay === true`；`getRegradeContext` & `/audit-detail` 100% 还原 `rawJsonl`；`/model-calls` 缺失记录返回 404；`listTemplatesForAnalytics`/`getTemplateForAnalytics` 全字段正常；`getHistoryOverview().pendingReviewCount = 20` 与前端口径一致 | PASS |
| 37 MB 最大模板单条更新写盘 | `humanReview` p50 **0.358 ms**（Before 218.40 ms，**-99.84% / 610×**）；`siteSubmission` p50 **0.274 ms**（Before 213.96 ms，**-99.87% / 781×**），写盘量 ~52 MB → ~14.6 KB WAL | PASS |
| 并发读写压测（10 路写 + 20 路列表/详情并发读） | 总耗时 **178.35 ms**，**0 报错、0 锁超时、0 脏读** | PASS |
| 坏库防覆盖保护与双路径恢复 | 破坏 `history.sqlite` 后写路径严格抛错中止并保持原损字节未被覆盖；`quarantineAndRecoverCorruptedDatabase()` 验证 **路径 A：`recovered_from_backup`（从在线热备 `history.sqlite.bak` 恢复 1,895 条）** 与 **路径 B：删除热备后 `recovered_from_legacy_json`（从只读原 JSON 无损重建 1,895 条）** 双路径 100% 成功 | PASS |

---

## 第 4 章：Before vs After 真实 Electron 全场景量化对照与实机核图

改造后采用与第 1 章完全一致的隔离数据集（19 模板 / 1,895 份）、窗口尺寸（`1546 × 923` DIP / `120 DPI`）和同步 `offsetHeight` 布局冲刷口径，通过 `npm run ui:inspect -- start --session perf-after --data-dir "...\tmp\perf-after-verify"` 运行 `tmp/verify-electron-e2e-after.mjs`（原始产物 `tmp/electron-e2e-after.json`），验毕已 `stop` 释放全部会话进程。

### 4.1 后端存储层 & 真实 Electron 端到端 Before vs After 全景对照表

| 验收场景 / 指标 | Before（第 1 章基线） | After（终审实测） | 变化（Δ% / 提速倍率） |
|---|---:|---:|---:|
| 后端热态 `getHistoryRevision()` | 1.21 ms（且逐出 LRU） | **0.013 ms**（p95 0.023 ms） | **-98.9% (93×)** |
| 后端热态壳角标 `getHistoryOverview()` | 666.01 ms / 16.419 MB | **0.013 ms** / **0.18 KB** | **-99.998% / -99.999% 体积** |
| 后端热态 `listTemplates()` | 1.53 ms（冷 413.53 ms） | **0.222 ms**（p95 0.270 ms） | **-85.5% (6.9×)** |
| 后端热态全库摘要（`dedupeRubrics=1`） | 666.01 ms / 16.419 MB | **0.015 ms**（p95 0.133 ms）/ **5.237 MB** | **-99.998% / -68.1% 体积** |
| 后端热态 37 MB 大模板摘要（`templateId` 直查） | 666.01 ms（全库扫描） | **0.014 ms**（p95 0.027 ms）/ **1.079 MB** | **-99.998% / -93.4% 体积** |
| 后端热态单条详情（`?recordId=&light=1`） | 573.84 ms（p95 741.10 ms） | **0.168 ms**（p95 0.206 ms）/ **27.17 KB** | **-99.97% (3,416×)** |
| 后端懒加载 `/model-calls` & `/audit-detail` | 0.29 ms（全进页强拉） | **0.096 ms** / **0.069 ms**（按需直透传） | **首屏零读取** |
| 后端模板详情轻量（`?includeRecords=0`） | 44.53 ms / 9.688 MB | **0.030 ms** / **5.19 KB** | **-99.93% / -99.95% 体积** |
| 后端单条写入（37 MB 大模板 `humanReview` / `siteSubmission`） | 218.40 / 213.96 ms（~52 MB 写盘） | **0.358 / 0.274 ms**（~14.6 KB WAL） | **-99.84% (610×) / -99.87% (781×)** |
| **E2E 场景 A1：冷进入 `/history`** | 760.2 ms / 16.425 MB | **355.5 ms** / **5.243 MB** | **-53.2% / -68.1% 体积** |
| **E2E 场景 A2：热重进 `/history`（5 次 p50 / p95）** | 1,235.8 / 1,600.6 ms（16.425 MB） | **26.7 / 35.3 ms**（**62 B**, 0 闪屏, 0 LT） | **-97.8% (46.3×) / -99.9996% 体积** |
| **E2E 场景 A3：页内切换模板卡片（p50 / p95）** | 49.2 / 53.6 ms | **42.2 / 46.7 ms**（0 LT） | **-14.2%（全部 < 50 ms）** |
| **E2E 场景 B1：首进 37 MB 大模板详情（就绪 / 含图）** | 863.8 / 923.8 ms（16.494 MB, 9,992 DOM, 160 ms LT） | **104.6 / 104.6 ms**（**0.112 MB**, **436 DOM**, 73 ms LT） | **-87.9% / -88.7% / -95.6% DOM** |
| **E2E 场景 B2：37 MB 模板内热切第 2 份（预取命中）** | 239.5 / 317.2 ms（闪屏） | **26.1 / 26.1 ms**（0 闪屏, 0 LT） | **-89.1% / -91.8% (12.2×)** |
| **E2E 场景 C1：37 MB 同模板连切 × 6（p50 / p95）** | 354.3 / 433.5 ms（6/6 闪屏, 61 ms LT） | **15.2 / 18.8 ms**（**0/6 闪屏**, 0 LT, 258–670 DOM） | **-95.7% (23.3×)** |
| **E2E 场景 C1b：热缓存回切上一份 × 3（p50 / max）** | — | **9.2 / 11.0 ms**（**0 闪屏**, 62 B, 0 LT） | **瞬时无感切换** |
| **E2E 场景 C2：跨 Top 5 模板连切 × 5（p50 / p95）** | 577.2 / 617.7 ms（5/5 闪屏, 67 ms LT） | **32.5 / 46.5 ms**（**0/5 闪屏**, 0 LT） | **-94.4% (17.8×)** |
| **E2E 场景 C1+C2 全部 11 次连切（含图 p50 / p95 / max）** | 396.5 / 617.7 / 617.7 ms（11/11 闪屏） | **16.0 / 46.5 / 46.5 ms**（**0/11 闪屏**, **0 LT**） | **-96.0% (24.8×)，全程 < 50 ms** |
| **E2E 场景 C3a：详情返回 `/history` × 3（p50 / p95）** | 708.7 / 751.1 ms（16.425 MB） | **27.8 / 38.7 ms**（**62 B**） | **-96.1% (25.5×)** |
| **E2E 场景 C3b：从列表再进 37 MB 详情 × 3（p50 / p95）** | 1,099.0 / 1,118.1 ms（16.501 MB） | **11.1 / 11.6 ms**（**25–35 KB**, 0 LT） | **-99.0% (99.0×)** |
| **E2E 场景 C4：展开模型调用与重型审计折叠区** | 进页预挂载 6,608 DOM（展开 191 ms LT） | 折叠态仅 **436 DOM**，展开按需并发拉取 **49.5 KB**（4 卡完整呈现，单卡展开 **19.7 ms**） | **首屏 DOM -93.4%，真懒加载生效** |
| **API 进程树峰值 Private 内存（结束稳态）** | 1,563.86 MB（结束 1,366.21 MB） | **385.46 MB**（结束 **211.77 MB**） | **峰值 -75.4% (-1.18 GB) / 稳态 -84.5%** |
| **全应用（API + Electron）峰值 Private 内存** | 2,666.93 MB（2.67 GB） | **1,364.19 MB（1.36 GB）** | **-48.8%（立省 1.30 GB）** |

### 4.2 终审实机截图清单（全部 5 张均经 `read_file` 人工读图核验，非加载中伪稳态、无破图、无排版回退）

1. `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\61d9ecfd-b5b2-4944-85a2-8fc4b57b7644\after-history-list.png` — 全库批改记录列表页（`有效答卷 1875 份 · 已完成 1855 份 · 待人工核对 20 份`，顶部角标 `20` 与 `/api/history-overview` 一致，12 主力批次卡片与列表数据稳态清晰）。
2. `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\61d9ecfd-b5b2-4944-85a2-8fc4b57b7644\after-history-big-template.png` — 37 MB 最大模板「高一物理试题」（376 份有效 / 均分 4.57/10 / 逐问得分条 / `12 份切图证据` 精准还原 `artifactCount`）。
3. `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\61d9ecfd-b5b2-4944-85a2-8fc4b57b7644\after-detail-big-template.png` — 37 MB 大模板详情首屏（`05527cb1...`，第 1/378 份，原图清晰、LaTeX 公式与评分点正常、首屏 DOM 仅 436 节点）。
4. `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\61d9ecfd-b5b2-4944-85a2-8fc4b57b7644\after-detail-expanded-audit.png` — 展开「完整报告与调用记录」与第 1 次模型调用技术信息（4 次调用从 SQLite `record_heavy_payloads` 冷表按需拉取，`System Prompt` / `User Prompt` / `模型原始 HTTP 返回` / `Token` 零损失展示）。
5. `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\61d9ecfd-b5b2-4944-85a2-8fc4b57b7644\after-detail-crop-and-calls.png` — 板块模型详情（`8608de90...`，带 `--with-artifacts` 核验）切换左侧「全卷题号定位图」（红/蓝定位框清晰）且右侧「原卷笔迹超清特写」与采信/划改双态对照完整无破图。

---

## 第 5 章：全量构建测试门禁、文件边界审计与工具环境声明

### 5.1 合体后全量构建与测试门禁（全部 Exit Code 0）
- `npx tsc -b`：PASS（0 errors）
- `npx tsc -p tsconfig.server.json`：PASS（0 errors）
- `npx tsc -p tsconfig.electron.json`：PASS（0 errors）
- `npm run build`（`tsc -b && vite build`）：PASS（8.75s）
- `npx vitest run`：PASS（**116 passed | 6 skipped (legacy deprecated) / 930 passed | 125 skipped / 0 failed**）

### 5.2 代码与文件边界审计（共 22 个代码/配置/测试文件 + 活文档同步）
- **后端存储与契约（10 文件，commit `67654c3`）**：新增 `server/historySqliteStore.ts`、`server/historyMigration.ts`、`server/historyPayloadCodec.ts`、`server/historySqliteMigration.test.ts`；改造 `server/historyStore.ts`、`server/index.ts`、`shared/types.ts`、`scripts/ui-inspect.mjs`、`server/historyStore.test.ts`、`server/historyCache.integration.test.ts`。
- **前端缓存、预取与懒渲染（12 文件，commit `87fccea`）**：新增 `src/historyRecordsService.ts`、`src/historyRecordsService.test.ts`、`src/useVirtualHistoryList.ts`、`src/useVirtualHistoryList.test.ts`；改造 `src/recordDetailCache.ts`、`src/recordDetailCache.test.ts`、`src/answerImage.ts`、`src/answerImage.test.ts`、`src/DesktopApp.tsx`、`src/HumanReviewPanel.tsx`、`src/App.tsx`、`src/CommercialComplianceWorkbench.tsx`。
- **绝对隔离红线**：零触碰任务 1（`shared/subjectPacks*` / `server/nextgenGrading/*` / `server/gradingEngine.ts` / `shared/modelPrompts.ts`）、任务 2（`server/learningAnalytics*.ts` / `src/LearningAnalyticsPage.tsx` / `src/analytics/*`）、任务 3（`shared/formulaProtocol.ts` / `src/Formula.tsx` / `src/math.ts`）；零提交 `.data/` 或 `tmp/`。

### 5.3 安全边界与测试工具说明
- **主仓 `.data` 零触碰**：全过程仅从 `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\.data` 单向只读复制至工作树 `tmp/perf-data-ro`，一切迁移、压测、破坏性坏库演练与 Electron 运行均在隔离副本执行，主仓数据绝对零写入。
- **隐藏窗口 1 Hz `rAF` 节流说明**：`npm run ui:inspect` 以 `show: false` 隐藏模式运行 Electron，Chromium 后台策略将 `requestAnimationFrame` 降频至 1 Hz。Before 与 After 两组 E2E 交互耗时统一以目标 DOM 稳定 + 同步 `document.body.offsetHeight` 布局冲刷计测，截图前额外等待双 `rAF` 提交确保捕获真实渲染稳态，全部会话（`perf-baseline`、`perf-after`、`perf-after-shots`）均已 `stop` 干净回收。
