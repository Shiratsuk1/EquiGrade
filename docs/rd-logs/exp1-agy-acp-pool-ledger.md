# 探索方向 1：衡准 AGY ACP 进程常驻增强与多槽位预热会话池研发台账

- **分支**：`feat/agy-acp-resident-pool`（基于本地 `master @ 42f6a9c`）
- **隔离工作区路径**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-agy-acp-resident-p-1a4d78d77a590707`
- **日期**：2026-11-28
- **状态**：`COMPLETED`（全量类型检查、服务端构建、932 项单测与真实 `agy.exe` 实网压测均通过，零孤儿进程残留）

---

## 1. 基线源码审计（`master @ 42f6a9c`）

第一手核验 `server/agyAcpClient.ts`（1220 行）、`server/index.ts`（1504-1521 行）及 `server/agyAcpClient.test.ts`，确认以下四项缺口：

1. **单槽位预热瓶颈**（`server/agyAcpClient.ts:129-133, 628-749`）：仅维护 1 个 `standbySession`（TTL 5 分钟）。批量并发批改（如 3~6 并发）时，第 1 个请求消费槽位，第 2~N 个并发请求全部退化为冷 `session/new` + `session/set_model`。
2. **缺少空闲保活与自动拉起**（`server/agyAcpClient.ts:203-223, 488-502`）：进程意外退出或管道半开时仅被动等待下一批请求打入才冷重启；缺少周期性保活巡检（Keepalive）、指数退避自动拉起（Auto-Respawn）与熔断保护。
3. **宿主环境变量污染导致认证失败**（`server/agyAcpClient.ts:151-153, 563-568`）：`defaultSpawner` 直接继承父进程 `process.env`，未剥离 T3 Code / SSH 宿主注入的 `AGY_ACP_FORCE_FILE_STORAGE`、`SSH_CONNECTION`、`SSH_CLIENT`、`SSH_TTY`、`GEMINI_HOME`，导致 `agy.exe` 误判 SSH 模式并跳过 Windows Credential Manager 中的 `C:\Users\Yumemizuki\.hengzhun-agy`（`cloudstayapi@gmail.com`），实测稳定复现 `agy acp session/new 失败 (-32000): Authentication required`。
4. **缺少可观测性与真实并发基准证据**：未暴露结构化守护进程/池状态遥测及只读健康端点，缺少基于真实 `agy.exe` 的 Before/After 量化实测。

---

## 2. 架构设计与交付清单（严格恪守跨蜂群写边界）

| 文件（完整绝对路径） | 类型 | 核心职责 |
| --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-agy-acp-resident-p-1a4d78d77a590707\server\agyAcpPool.ts` | 新增 | 可配置多槽位预热会话池：`HENGZHUN_AGY_POOL_SIZE`（默认 `3`，限幅 `1..8`）、`HENGZHUN_AGY_SESSION_TTL_MS`（默认 5 分钟）、有界并发补仓（默认 `2`，限幅 `1..4`）；原子同步 `take`（优先精确匹配 `modelId` 跳过 `session/set_model`，次选 FIFO 槽位切换模型）；TTL 淘汰与在途补仓追踪。 |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-agy-acp-resident-p-1a4d78d77a590707\server\agyAcpHealth.ts` | 新增 | `buildSanitizedAgyAcpEnv()`（大小写不敏感剥离 `AGY_ACP_FORCE_FILE_STORAGE`、`SSH_CONNECTION`、`SSH_CLIENT`、`SSH_TTY`、`GEMINI_HOME`）；指数退避+抖动计算；滚动延迟统计（冷/热 `acquireMs` 与 `firstContentMs`）；守护状态与重启恢复耗时遥测。 |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-agy-acp-resident-p-1a4d78d77a590707\server\agyAcpClient.ts` | 增强 | 集成多槽位预热池与常驻进程监管器（周期性保活 `runAgyAcpHealthCheck()`、`exit`/`error`/`EPIPE`/`stdout EOF` 单次拆解 + 后台自动退避拉起 + 熔断 `degraded`、优雅关闭统一释放池内/活跃/在途会话且禁止滞后误拉起、单请求超时/`AbortSignal` 严格隔离、迟到 `session/new` 自动防泄漏关闭）；导出 `getAgyAcpDaemonStatus()`、`getAgyAcpPoolConfig()`、`configureAgyAcpPoolForTests()`、`resetAgyAcpTelemetryForTests()` 及 `acquireMeta`。 |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-agy-acp-resident-p-1a4d78d77a590707\server\index.ts` | 极简增量（+10/-1 行） | 新增只读健康端点 `GET /api/health/agy-acp`，返回 `getAgyAcpDaemonStatus()`；**未触碰任何历史记录路由或其他业务路由**。 |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-agy-acp-resident-p-1a4d78d77a590707\server\agyAcpClient.test.ts` | 增强 | 保持原有 16 项回归测试全绿，新增多槽位并发与环境变量清洗测试（共 17 项）。 |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-agy-acp-resident-p-1a4d78d77a590707\server\agyAcpPool.fault.test.ts` | 新增 | 16 项高强度故障注入与并发回归单测（6 并发抢池无竞态、补仓并发上限、模型感知选槽、空闲 SIGKILL 自动拉起与满池补仓、请求中途崩溃与熔断、指数退避、stdout EOF / stdin EPIPE / ECONNRESET 无未捕获异常、超时与 Abort 隔离、迟到 `session/new` 防泄漏、TTL 淘汰与周期保活、优雅关闭全槽释放、5 项污染环境变量剥离、遥测与限幅校验）。 |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-agy-acp-resident-p-1a4d78d77a590707\scripts\bench-agy-acp-pool.ts` | 新增 | 真实本机 `agy.exe` + `C:\Users\Yumemizuki\.hengzhun-agy` 六阶段实网对比压测脚本（`--mode before\|after`），内置零孤儿进程核验。 |

- **禁区核查**：`server/nextgenGrading/*`、`server/gradingEngine.ts`、`server/learningAnalytics*`、`server/historyStore.ts`、`shared/formula*`、`src/DesktopApp.tsx`、`src/desktop.css` 及主仓 `.data` 均 **0 修改**。

---

## 3. 编译、构建与自动化测试实证

在隔离工作区执行全量验证（所有命令 `Exit Code 0`）：

1. **服务端类型检查**：`tsc --noEmit -p tsconfig.server.json` -> **PASS（Exit 0）**
2. **全仓类型检查**：`tsc --noEmit` -> **PASS（Exit 0）**
3. **服务端编译构建**：`npm run build:server` -> **PASS（Exit 0）**
4. **全量 Vitest 测试套件**：`npm test` -> **PASS（Exit 0，114 passed | 6 skipped，共 932 passed | 125 skipped / 1057 tests，9.87s）**
   - `server/agyAcpClient.test.ts`：**17/17 passed**（1.42s）
   - `server/agyAcpPool.fault.test.ts`：**16/16 passed**（2.90s）
   - `server/modelClient.test.ts`：**51/51 passed**（4.91s）
   - `server/modelStreamTelemetry.e2e.test.ts`：**2/2 passed**（5.24s）

---

## 4. 真实 `agy-cli://local` 实网压测对比（Before vs After）

- **真实运行目标**：`C:\Users\Yumemizuki\AppData\Local\agy\bin\agy.exe`（`--gemini-dir C:\Users\Yumemizuki\.hengzhun-agy`，账号 `cloudstayapi@gmail.com`），模型 `gemini-4-neon-low`，严格 JSON Schema `{"ok":true,"n":<idx>}`。
- **原始采样数据**：
  - Before（`master @ 42f6a9c`）：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\865445d8-e058-4b4b-8c6e-821a74a32be7\scratch\bench-before.json`
  - After（`feat/agy-acp-resident-pool @ dae9a38`）：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\865445d8-e058-4b4b-8c6e-821a74a32be7\scratch\bench-after.json`

### 4.1 客观实测对比表

| 指标 | Before（基线 `42f6a9c`，单槽） | After（增强池 `dae9a38`，3 槽+监管） | 绝对差值（Δ = After - Before） | 相对变化（%） | 显著性客观评估 |
| --- | ---: | ---: | ---: | ---: | --- |
| **Stage 1：污染环境变量认证探针**（注入全部 5 项污染变量） | **失败**（`174.1 ms`，`-32000: Authentication required`） | **通过**（`4882 ms`，有效 JSON，冷获取 `1808 ms`） | 阻断性缺陷消除 | `0% -> 100%` | 确定性修复（全 6 阶段均在污染父环境下运行通过） |
| **Stage 2：`warmupAgyAcpDaemon()` 预热耗时** | `2533.5 ms`（1 槽，需外部清洗环境） | `1874.7 ms`（3/3 槽就绪 @ `1874.9 ms`，污染父环境） | `-658.8 ms` | `-26.0%` | 大幅提升（且同时完成 3 槽并发预热） |
| **Stage 3：1 并发顺序热请求 Duration P50**（`n=3`） | `3346.0 ms`（均值 `3108.3 ms`） | `3698.0 ms`（均值 `3797.7 ms`，`seq-1=2453 ms`） | `+352.0 ms` | `+10.5%` | 远端模型推理长尾波动主导（本地 `acquireMs=[1, 0, 0] ms`，3/3 命中池） |
| **Stage 3：1 并发顺序热请求 TTFT P50**（`n=3`） | `3073.0 ms`（均值 `2970.0 ms`） | `3629.0 ms`（均值 `3710.3 ms`，`seq-1=2335 ms`） | `+556.0 ms` | `+18.1%` | 同上（`seq-3` 远端推理 `5167 ms` 抬高样本 P50） |
| **Stage 4：3 并发突发总墙钟耗时（Burst Wall）** | `4985.6 ms` | **`2592.7 ms`** | **`-2392.9 ms`** | **`-48.0%`** | 大幅提升（消除第 2~3 并发冷 `session/new` 阶梯排队） |
| **Stage 4：3 并发突发 Duration P50 / P95** | `3692.0 / 4855.7 ms` | **`2516.0 / 2584.4 ms`** | `-1176.0 / -2271.3 ms` | **`-31.9% / -46.8%`** | 大幅提升（均值 `3831.0 -> 2496.7 ms`，`-34.8%`） |
| **Stage 4：3 并发突发 TTFT P50 / P95** | `3616.0 / 4845.4 ms` | **`2295.0 / 2448.9 ms`** | `-1321.0 / -2396.5 ms` | **`-36.5% / -49.5%`** | 大幅提升（均值 `3776.7 -> 2347.3 ms`，`-37.8%`） |
| **Stage 4：3 并发突发会话池命中率** | 理论上限 `1/3`（`33.3%`） | **`3/3`（`100.0%`）**，`acquireMs=[0, 0, 1] ms` | `+2 hits` | `+66.7 pp` | 显著跨档 |
| **Stage 5：SIGKILL 后空闲主动后台自愈** | `false`（空闲态不自愈，依赖下一次请求被动触发） | **`true`**：守护进程 **`653.1 ms`** 恢复 `ready`（`lastRestartRecoveryMs=621 ms`，PID `53032 -> 10332`，`gen 2 -> 3`，`restartCount=1`）；3/3 满池 **`2384.7 ms`** 自动补满 | 被动重建 -> 主动自愈 | N/A | 能力质变 |
| **Stage 5：SIGKILL 后下一用户请求 Duration / TTFT** | `5278.0 / 5224.0 ms`（被迫冷重启） | **`4152.0 / 4000.0 ms`**（命中自愈后精确模型热槽，`acquireMs=0 ms`） | `-1126.0 / -1224.0 ms` | `-21.3% / -23.4%` | 明显提升 |
| **本地会话获取开销（冷 `session/new` vs 池热命中）** | 冷 `session/new` 实测 `1808 ms` | 热命中 P50 **`0 ms`** / P95 **`1 ms`**（预热后 `7/7 = 100.0%` 命中） | `-1808 ms` | `-100.0%` | 大幅提升 |
| **Stage 6：优雅关闭与零孤儿进程校验** | `0` 自有 / `0` 新增孤儿（`PASS`） | `0` 自有 / `0` 新增孤儿（`PASS`，`shutdown` 调用 `0.3 ms`） | 持平 | `0` 孤儿残留 | 严格达标 |

### 4.2 遥测快照与零孤儿进程实证
- After 阶段预热后全部 7 次业务请求（Stage 3×3 + Stage 4×3 + Stage 5×1）池命中率 **`7/7 (100.0%)`**（4 次精确模型命中 + 3 次同池切换模型命中；计入 Stage 1 预热前冷探针则总计 `7/8 = 87.5%`）。
- 实测结束后经 PowerShell `Win32_Process` 全量核查，本机仅剩测前即存在的 2 个外部宿主进程（PID `36956`、`45656`），本次压测派生进程残留数为 **`0`**。

---

## 5. 结论

衡准 `agy-cli://local` 通道现已实现**生产级常驻进程监管 + 多槽位预热会话池 + 宿主污染环境变量免疫 + 结构化健康遥测**闭环：
- 彻底修复受控宿主（T3 Code / SSH）注入 `AGY_ACP_FORCE_FILE_STORAGE` / `SSH_*` / `GEMINI_HOME` 导致的 `Authentication required` 认证故障；
- 3 并发实网突发墙钟耗时由 `4985.6 ms` 降至 `2592.7 ms`（`-48.0%`），P95 TTFT 由 `4845.4 ms` 降至 `2448.9 ms`（`-49.5%`），本地会话获取开销由 `1808 ms` 降至 `0~1 ms`（命中率 `100.0%`）；
- `agy.exe` 遭受 `SIGKILL` 后无需等待用户请求，可在 `653.1 ms` 内自动拉起并在 `2384.7 ms` 内补满 3 槽热池；优雅停止可确保 `0` 孤儿进程残留。
