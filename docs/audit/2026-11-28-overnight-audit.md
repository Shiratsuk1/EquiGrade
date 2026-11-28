# 衡准 · EquiGrade 通宵全栈审计与验收总报告（2026-11-28）

- **项目绝对路径**：`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统`
- **审计基线**：分支 `master`（`HEAD = e7e601f`，`fix(agy): isolate AGY ACP profile directory and polish credentials UI`）+ 当前主工作区未提交特性与多角色审计修复
- **协同审计角色**：
  - `eq-ui-e2e`：真实隐藏 Electron 无窗端到端巡检、空态验收与两轮实机核图
  - `eq-frontend-fix`：React / CSS / Electron 主进程 / Preload / 站点插件审计与外科修复
  - `eq-backend`：服务端核心链路、文档公式解析、整卷导入、SSE 遥测与 Worktree 只读盘点
  - `eq-edge-tester`：7 套独立极限边界测试矩阵（48 用例）构建与缺陷拦截复验
  - `eq-docs`：全仓库 Markdown 文档漂移审计、架构不变量对齐与本总报告编撰

---

## 一、 验收裁定与三栏证据摘要（对齐 `AGENTS.md §5` 五道门禁）

> **综合裁定**：**本地构建、全量单测、极限边界套件、生产冒烟与隐藏 Electron 真机两轮 E2E + 空态全检均已闭环通过（P0/P1 清零）**；因涉及真实登录态第三方阅卷站（智学网 / 睿芽云）、Windows 原生交互剪贴板与 `.exe` 安装包真机实装的边界无法在无人值守本地环境覆盖，按 `AGENTS.md §5.5` 红线标注为：**「本地全链路实证通过，待真机登录态站点与打包安装器实装终验」**。

### 1. 已实证项（`confirmed`）
- **全量类型检查与构建**：`npx tsc -b`、`npm run build`、`npm run build:server`、`npm run build:electron`（含 `preload.cjs` / `targetPreload.cjs` esbuild 产物）全部 **Exit Code 0**。
- **全量单元与集成测试回归**：`npx vitest run` — **116 passed | 2 skipped (118) 文件，1019 passed | 4 skipped (1023) 用例，Exit Code 0**（2 个 skipped 文件 / 4 个 skipped 用例为依赖本地实时样本开关的可选重放套件：`server/largeQuestionReplay.test.ts`、`server/largeQuestionReplayContract.test.ts`、`server/smallQuestionRealRecordE2E.test.ts`）。
- **新增 7 套极限边界测试**：`48 / 48` 用例全部通过，真实拦截并复验闭环了 4 类新增前后端边界缺陷及 3 类 Word/MTEF/整卷解析缺陷。
- **生产冒烟测试**：`npm run test:smoke` — **6 / 6 PASS**（538ms）。
- **真实隐藏 Electron E2E 两轮实测与空态全检**：
  - 第 1 轮（`swarm-e2e`）覆盖 9 大主路由 `scan --scroll`、1546×923 常规视口与 1180×720 最小视口、端到端交互实测，共捕获 **2 项 P0、3 项 P1、2 项 P2**；
  - 经 `eq-frontend-fix` 与 `eq-edge-tester` 外科修复后，第 2 轮（`swarm-e2e-v2`）针对全部 **7 / 7 缺陷实机核图复测 PASS**；
  - `swarm-empty` 空数据库/空模型配置 11 路由巡检（`/`、`/analytics`、`/templates`、`/templates/new`、`/history`、`/logs`、`/models`、`/debug/browser`、`/debug/plugins`、`/settings`、`/ambient`）**0 白屏、0 崩溃、0 `console.error`、0 `pageerror`、0 破图、0 真横向溢出**；
  - 全部 `ui:inspect` 会话均已干净 `stop`，实测 **`RESIDUAL_PROCESS_COUNT = 0`**，全程无可见前台窗口。

### 2. 文档同步项（`confirmed`）
已严格在写入边界内完成以下 **7 份核心活文档与治理文档** 的漂移修复与架构对齐，并新增本审计总报告（共 8 份文档文件，未触碰任何 `.ts`/`.tsx`/`.css`/`package.json`）：
1. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\README.md`
2. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\AGENTS.md`
3. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\CLAUDE.md`
4. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\CONTRIBUTING.md`
5. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\SECURITY.md`
6. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\docs\architecture-and-invariants.md`
7. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\docs\background-ui-inspection.md`
8. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\docs\audit\2026-11-28-overnight-audit.md`（本报告）

### 3. 未覆盖 / 受限边界（`unknown` / 待人工与真机核验）
- **真实登录态第三方阅卷站点**：智学网与睿芽云真实账号登录后的答卷提取、写分、打“优”、提交回读与自动翻页（本地 `zhixue-mock` 与单测不替代真站验收）。
- **Windows 真机原生桌面交互**：资源管理器 `CF_HDROP` 多文件复制粘贴实操与 `powershell.exe` 多文件回退分支在真实桌面会话下的 `MainWindowHandle = 0` 进程级核验（单测已锁死 `windowsHide: true` 与超时回退）、Windows 原生文件对话框与 Mica 合成窗口标题栏效果。
- **安装包真机实装与真实大模型外呼**：`npm run package:win` 生成 `.exe` 安装器实装测试、真实大模型 API / AGY ACP 守护端到端实卷批改与耗时回归。

---

## 二、 全链路验证命令与结果总览

| 验证项 | 执行命令 | 实证结果 | 退出码 |
|---|---|---|---|
| 前端与共享类型检查 | `npx tsc -b` | 0 错误 | `0` |
| 服务端类型检查与构建 | `npm run build:server` (`tsc -p tsconfig.server.json`) | 0 错误 | `0` |
| Electron 类型检查与 Preload 打包 | `npm run build:electron` | 0 错误（`preload.cjs`、`targetPreload.cjs` 已更新） | `0` |
| 前端生产构建 | `npm run build` (`tsc -b && vite build`) | 0 错误（`dist/` 已更新） | `0` |
| 全量 Vitest 回归套件 | `npx vitest run` | **116 passed \| 2 skipped (118)** 文件，**1019 passed \| 4 skipped (1023)** 用例（8.96s） | `0` |
| 新增极限边界测试套件（7 文件） | `npx vitest run server/*.edge.test.ts src/**/*.edge.test.ts electron/**/*.edge.test.ts` | **7 / 7 文件，48 / 48 用例 PASS** | `0` |
| 生产冒烟测试 | `npm run test:smoke` | **6 / 6 PASS**（538ms） | `0` |
| 隐藏 Electron 第 2 轮复测 + 空态 | `npm run ui:inspect -- start/scan/evaluate/stop`（`swarm-e2e-v2`、`swarm-empty`） | **7/7 缺陷修复 PASS**；空态 **11 路由 0 报错/0 白屏**；残留进程 **0** | `0` |

---

## 三、 文档漂移审计、规范化修复与历史文档整理建议

### 3.1 今日核心特性与活文档对齐核查

| 特性维度 | 源码实证位置 | 对齐前漂移状态 | 已落地同步文档 |
|---|---|---|---|
| 物理动态图示模板库（5 套模型 + 自动匹配） | `src/analytics/physicsDiagrams/{registry.ts,templates/*.ts}` | 仅笼统提及“模板库”，未列出 5 套模型与 `matchPhysicsDiagramTemplate` | `README.md`、`AGENTS.md`、`docs/architecture-and-invariants.md`、`CLAUDE.md` |
| 多学科 9 学科底座与聚合策略 | `shared/subjectPacks.ts`、`server/gradingEngine.ts` | `CLAUDE.md` 完全缺失；`README`/`AGENTS`/`architecture` 已覆盖 | `CLAUDE.md` |
| 解法标签、平行班对比与讲义打印路由 | `src/analytics/{BatchSliceSelector.tsx,SideBySideContrastBoard.tsx,AnalyticsPrintReportPage.tsx}` | 未记录独立打印路由 `/analytics-print/:templateId/:mode` | `README.md`、`docs/architecture-and-invariants.md` |
| 实时流式遥测 SSE 与 `/ambient` | `server/index.ts`（`GET /api/logs/stream`）、`src/AmbientMonitorView.tsx` | `README.md` 核心特性与 `docs/background-ui-inspection.md` 导航示例缺 `/ambient` | `README.md`、`docs/architecture-and-invariants.md`、`docs/background-ui-inspection.md`、`CLAUDE.md` |
| Word OMML / MathType MTEF v5 与整卷导入 | `server/{documentExtractor.ts,wordMath.ts,mathtypeMtef.ts,examPaperImporter.ts}` | `CLAUDE.md` 缺失；`background-ui-inspection.md` 未说明 `?mode=paper` 须通过 UI 点击进入（`navigate --path` 拒绝 `?`/`#`） | `CLAUDE.md`、`docs/background-ui-inspection.md` |
| 统一 EquiGrade 品牌视觉资产体系 | `public/brand/*`、`src/assets/illustrations/*`、`scripts/generate-brand-assets.mjs` | 活文档未登记单源生成脚本与资产路径 | `README.md`、`AGENTS.md`、`docs/architecture-and-invariants.md` |
| 本地 AGY ACP Profile 隔离与热备 | `server/agyAcpClient.ts`（`~/.hengzhun-agy`、`StandbySession` 5m TTL、`warmupAgyAcpDaemon`） | 缺少具体隔离目录路径、`agy-cli://acp` 允许值及安全策略条目 | `README.md`、`SECURITY.md`、`docs/architecture-and-invariants.md`、`CLAUDE.md` |
| 悬浮阅卷插件现状核查（**重要事实纠偏**） | `electron/plugins/runtime.ts:289-360`、`src/DesktopApp.tsx:6692-6696`、`electron/main.ts` | 经源码与协调者回溯确认**未移除**悬浮插件（保留能力与设置开关，第 2 轮已将默认 `defaultCollapsed` 改为 `true` 防遮挡，并在 `standalone_commercial` 下阻断、切回 `full_internal` 自动重建视图） | `docs/architecture-and-invariants.md`（按真实代码状态精确记载） |
| 系统剪贴板文件粘贴支持 | `electron/clipboardFiles.ts`、`src/clipboardFiles.ts`、`shared/electron.ts`（`clipboard:read-files`） | `CLAUDE.md`、`SECURITY.md` 缺失 | `CLAUDE.md`、`SECURITY.md` |
| NextGen 墨迹核对简化 & `CurrentGradingFlow` 单源 | `server/nextgenGrading/inkReconciler.ts`、`src/GradingFlowDemo.tsx`、`src/gradingFlowDemoModel.ts` | `AGENTS.md` 仍指向 `DesktopApp.tsx` 的 `CurrentGradingFlow` 而未指明底层模型在 `gradingFlowDemoModel.ts`；`CLAUDE.md` 仍残存已删除的 `reviewNumericFinalAnswers` | `AGENTS.md`、`CLAUDE.md`、`CONTRIBUTING.md`、`docs/architecture-and-invariants.md` |
| `package.json` 脚本与测试口径 | `package.json:9-27` | `docs/architecture-and-invariants.md` 缺 `npm start` 与 `npm run analyze:model-latency`；`CONTRIBUTING.md` 硬编码陈旧 `438+ 用例` 且缺 `test:smoke` / `ui:inspect` | `docs/architecture-and-invariants.md`、`CONTRIBUTING.md`、`CLAUDE.md` |

### 3.2 各文档具体修订摘要
- **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\CLAUDE.md`（重度漂移清除）**：原文件停留在 `2026-11-14`，内嵌 140 行过时旧版 `AGENTS.md` 副本（错误宣称 PaddleOCR 为默认定位引擎、引用已移除函数、缺失全部 11 月下旬新增子系统）。现已重构为精简权威导览，单源指向 `AGENTS.md` 与 `docs/architecture-and-invariants.md`，彻底消除双份维护漂移。
- **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\CONTRIBUTING.md`**：移除陈旧 `438+ 用例` 静态数字，补齐 `npm run test:smoke`、`npm run ui:inspect` 与大改动活文档同步要求，扩充 `.data/history-records/`、`.data/config-backups/`、PII 映射库与 `output/` 禁提交说明。
- **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\SECURITY.md`**：补全独立商用合规模式物理隔离（`E_COMMERCIAL_COMPLIANCE_BLOCKED` HTTP 403）、批量切题 AES-256-GCM 本地 PII Vault、`secretRedaction.ts` 新脱敏模式（`oc_sk_` / `AQ.` / `AIza` / `CF-Access-Client-Secret`）、AGY ACP `~/.hengzhun-agy` 隔离、`config-backups` 原子备份与 `HENGZHUN_UI_INSPECTION=1` 仅开发态回环令牌边界。
- **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\docs\architecture-and-invariants.md`**：补齐 5 套物理动态图模板与自动匹配、AGY ACP 隔离目录与热备细节、第 2.7 节统一品牌资产、第 3.1 节 `submissionRecordQueue` 有序异步队列 / `backgroundThrottling: false` / 悬浮插件默认折叠与模式切回重建机制、第 3.2 节完整路由全景与 `gradingFlowDemoModel.ts` 单源说明、第 5.1 节补全 `npm start` / `analyze:model-latency` / `generate-brand-assets.mjs`。
- **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\docs\background-ui-inspection.md`**：补充快照复制包含 `history-records/` 与 `learning-analytics/`；增补 `/ambient`、`/analytics/<templateId>`、`/jobs/current` 导航示例，并明确 `navigate --path` 正则（`/^\/(?!\/)[^?#\\]*$/`）不接受查询串，进入 `/templates/new?mode=paper` 须通过 `evaluate --file` 点击页面入口。
- **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\README.md` & `AGENTS.md`**：补全 5 套物理动态图名称、SSE `/ambient` 实时遥测、品牌视觉资产体系、AGY ACP `~/.hengzhun-agy` 隔离与 `GradingFlowDemo.tsx`/`gradingFlowDemoModel.ts` 索引。

### 3.3 根目录零散文档与历史文档整理建议（均已保留，未擅自删除）

| 文件 / 目录绝对路径 | Git 状态 | 当前定位与现状 | 整理建议 |
|---|---|---|---|
| `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\SMALL_QUESTION_PIPELINE_LUNA_PLAN.md` | 已 `.gitignore`（`*PLAN*.md`） | 2026-10-18 早期小题链路实施草案（仍假设依赖 PaddleOCR，已完全过时） | 建议移入本地归档目录或经确认后清理，避免干扰根目录阅读 |
| `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\design-directions.md`、`design-research.md` | 已 `.gitignore` | 2026-11-14 视觉探索与旧版诊断研究文档 | 建议归档至 `docs/archive/`（本地保留），保持根目录仅留项目入口文档 |
| `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\docs\antigravity_plans\` 与 `docs\workbench-redesign\` | 已跟踪（Git） | 两个目录下存在 3 份同名工作台重设计文档（`spotlight-tour-implementation.md`、`workbench-design-spec-and-aesthetic-standards.md`、`workbench-redesign-proposal.md`），经 SHA-256 校验字节数相差 176~475B（换行符/小修订差异） | 建议由用户确认保留 `docs/workbench-redesign/` 为唯一历史归档，将 `docs/antigravity_plans/` 中重复的 3 份合拢或标注只读归档，仅保留独有的 `live_grading_preview.md` |
| `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\docs\ai-agent-orchestration-plan.md` | 未跟踪 | 2026-10-23 早期规划文档，已在 `architecture-and-invariants.md §5.2` 明确标注为历史档案 | 保持只读历史参考即可 |

---

## 四、 前端 UI 与真实 Electron 端到端两轮审计闭环（`eq-ui-e2e` & `eq-frontend-fix`）

### 4.1 缺陷发现、外科修复与第 2 轮真机复测矩阵

| 编号 | 级别 | 问题现象与根因 | 修复文件（绝对路径） | 第 2 轮实证结论 |
|---|---|---|---|---|
| **P0-1** | **P0** | `/settings` 从独立商用合规模式切回「内部全功能模式」后，`electron/main.ts` 仅更新标题未重建已 `dispose()` 的 `browserSession`，工作台永久卡在「正在连接内嵌浏览器窗口」，且 `plugin:set-preferences` 报 `嵌入式浏览器尚未就绪` | `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\electron\main.ts`（抽取 `attachEmbeddedBrowserSession`，切回自动重建并广播 `browser:state` 与 `browser:request-surface`，`plugin:set-preferences` 安全回退）；`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\CommercialComplianceWorkbench.tsx` | **PASS**：无需重启自动重建并挂载 `WebContentsView`（`attached: true`, `bounds: 220,186,862x707`），`electron.log` 0 报错 |
| **P0-2** | **P0** | `tsconfig.electron.json` 与 `tsc -b` 严格类型检查报错（`electron/clipboardFiles.test.ts:50` `TS2322` 及两份新增 `*.edge.test.ts` 类型注解缺失），阻断 `build:electron` 与 `ui:inspect` 启动 | `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\electron\clipboardFiles.test.ts`；`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\clipboardFiles.edge.test.ts`；`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\electron\plugins\runtimeAndZhixue.edge.test.ts` | **PASS**：`tsc -b` / `build:electron` / `ui:inspect start` 均 0 错误通过 |
| **P1-3** | **P1** | 目标页悬浮插件 `#hengzhun-grading-plugin` 默认展开（`x:606..820, y:543..680`），遮挡 `zhixue-mock` 底部标注工具栏「○」「清空」（`y:524..570`） | `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\electron\browserSession.ts`、`electron\plugins\runtime.ts`、`src\DesktopApp.tsx`（遵从保留功能与设置开关裁决，将默认 `defaultCollapsed` 调整为 `true`） | **PASS**：默认收起为底部 38px 紧凑条带（`y:659..684`），与标注按钮零重叠 |
| **P1-4** | **P1** | `/debug/browser` 点击「下一份」直接泄露 Electron 底层前缀 `Error invoking remote method 'pipeline:plugin-diagnostic': Error:`，且文案未区分“未找到控件”与“已找到但被禁用” | `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\electron\plugins\zhixueAdapter.ts`（及 `zhixueAdapter.test.ts` 单测）；`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\DesktopApp.tsx`（经 `cleanPipelineError` 清洗） | **PASS**：准确提示「智学网下一份控件已找到，但当前处于禁用状态（需先提交当前答卷后才可翻页）」，无裸 IPC 前缀 |
| **P1-5** | **P1** | `/history/:id` 在无 `grading-artifacts/` 时原卷笔迹特写 `<img>` 缺少 `onError` 降级，直接显示原生破图图标 | `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\HumanReviewPanel.tsx`；`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\desktop.css`（新增 `.optical-evidence-fallback`、`.ai-nextgen-crop-fallback` 与自适应换行） | **PASS**：优雅降级为「笔迹特写图像暂不可用（原文件缺失或已清理）」占位卡片，0 破图 |
| **P2-6** | **P2** | `/templates/new?mode=paper` 解析含缺失题号试卷时，步骤 2 连续渲染两个重复黄色告警框 | `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\DesktopApp.tsx`（存在 `missingQuestionNumbers` 时过滤 `warnings` 中的重复缺失题号提示） | **PASS**：仅保留 1 组缺失题号提示（19 处 KaTeX 渲染、0 `katex-error`） |
| **P2-7** | **P2** | `/models` 分阶段调度行思考强度下拉文本截断为 `跟随默认（中（mediu...` | `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\ModelCredentialsHub.tsx`（精简为 `跟随默认 · 中度思考`）；`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\desktop.css`（拓宽第 4 列） | **PASS**：完整显示 `跟随默认 · 中` / `跟随默认 · 低`（`w:199, scrollW:198`），零截断 |

### 4.2 实机视觉证据截图索引（均由 `eq-ui-e2e` 亲自核图）
- 浮窗默认折叠零遮挡：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\ca2aa0da-ee80-41db-9ffa-73257d98c28b\07-v2-overlay-collapsed.png`
- 合规模式切回内嵌视图自动重建：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\ca2aa0da-ee80-41db-9ffa-73257d98c28b\08-v2-mode-restored.png`
- 历史记录笔迹特写缺图降级：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\ca2aa0da-ee80-41db-9ffa-73257d98c28b\09-v2-history-fallback.png`
- 物理母题动态仿真台（5 套 HiDPI Canvas 均非空白有效绘制）：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\ca2aa0da-ee80-41db-9ffa-73257d98c28b\02-analytics-physics-stage.png`
- 氛围工坊 `/ambient` SSE 计量台：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\ca2aa0da-ee80-41db-9ffa-73257d98c28b\04-ambient-sse-metrology.png`
- 空态评分标准页（`swarm-empty`）：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\ca2aa0da-ee80-41db-9ffa-73257d98c28b\10-empty-templates.png`

---

## 五、 后端源码审计与极限边界测试闭环（`eq-backend` & `eq-edge-tester`）

### 5.1 后端与边界逻辑已修复缺陷清单
1. **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\server\mathtypeMtef.ts`**（回归单测 `server\mathtypeMtef.test.ts`）：
   - 增加 `MtefReader` 嵌套深度上限（`MAX_MTEF_DEPTH = 64`），阻断 15,000 层恶意嵌套 MTEF 二进制触发栈溢出；
   - 修复 `skipNudge`、`skipRuler`、`TAG_MATRIX`（新增 `rows===0 || cols===0 || rows*cols>1024` 守卫）与 `TAG_COLOR_DEF` 越界推进问题；
   - 修复 `cleanupLatexSpacing()` 误伤前置数学变量/LaTeX 命令（如 `\alpha\mathrm{s}` 被破坏为 `\alph\mathrm{as}`）及 3+ 连续 `\text{}` 合并遗漏。
2. **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\server\documentExtractor.ts`**（回归单测 `server\documentExtractor.test.ts`）：
   - 新增类型化 `DocumentExtractError`（`statusCode = 400`，错误码 `DOCUMENT_MISSING_FILE | DOCUMENT_ENCRYPTED | DOCUMENT_CORRUPT | DOCUMENT_UNSUPPORTED_FORMAT | DOCUMENT_EMPTY_TEXT`），消除坏文档/加密文档返回 HTTP 500；
   - 修复 `tryConvertObjectElementToLatex()` 读取 OLE 项位于 `try/catch` 外部导致整份 DOCX 解析中止的缺陷；
   - 修复 `relationshipTarget()` 未捕获 `%ZZ` `URIError`、`extractWordContent.replace()` 缺少 `parentNode` 空判、`loadWordImage()` PNG 字节上限校验，以及用 `path.extname` 替代 `split(".").pop()` 防格式绕过。
3. **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\server\examPaperImporter.ts`**（回归单测 `server\examPaperImporter.test.ts`）：
   - 修复 `parseQuestionNumberSpec()` 静默吞负号/小数/连续区间符（`-5`、`1.5`、`9--11`、`9-11-13`）；
   - 修复顶层题号与内联答案正则对全角数字 `[0-9０-９]` 的支持，阻止解答题详解步骤 `1.`/`2.` 劫持答案表 `tableAnswers`；
   - 领域层 `importExamPaperTemplates()` 增加 `overrides.expectedTotalScore` `(0, 500]` 守卫与空题干+空答案+0 题图快速失败，透传 `parentOperationId` 支持强制停止立即中断视觉归属调用。
4. **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\server\systemLog.ts`**（由 `eq-edge-tester` 拦截，`eq-backend` 修复）：
   - `publishModelStreamTelemetry` 新增 `Number.isFinite()` 钳位与非有限可选字段（`ttfbMs`/`headersMs`/`firstContentMs`）剥离，阻断 `NaN`/`Infinity` 经 SSE 序列化污染前端遥测面板。
5. **`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\server\index.ts`、`server\agyAcpClient.ts`、`server\configStore.ts`**：
   - `server/index.ts` 映射 `DocumentExtractError` 为 HTTP `400` + `{ error, code }`，对齐 `/api/templates/import-paper` `overrides` 上限至 `200`（单条文本限 100,000 字符），进程 `SIGINT`/`SIGTERM` 退出前最佳努力刷新 `flushHistoryShardBackups()`（1.5s 超时保护）；
   - `server/agyAcpClient.ts` 统一 `resetDaemonState()` 存活判断为 `exitCode == null`；
   - `server/configStore.ts` 将 `info.dev` 纳入 `formatConfigStatStamp()` 与 `JsonFileCache.stamp()` 对齐。
6. **前端与 Electron 边界逻辑修复**（由 `eq-edge-tester` 拦截，`eq-frontend-fix` 修复）：
   - `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\electron\clipboardFiles.ts`：修复 `maxFiles: NaN` 导致 `.slice(0, NaN)` 静默丢弃全部文件；
   - `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\clipboardFiles.ts`：修复同页挂载 `accept:"image"` 与 `accept:"document"` 钩子时，`image` 钩子同步吞掉 `.docx` 粘贴事件；
   - `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\analytics\swingBeltFlight.ts`：钳位 `createMotion` 非有限/非正 `beltSpeed`、安全分母与 `stateAt` 负时间/越界下标，消除 `Infinity`/`NaN`。

### 5.2 新增 7 个独立极限边界测试文件清单（48 / 48 PASS）
1. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\server\examPaperImporter.edge.test.ts`（13 用例）：全角/中文/倒序/负号/小数题号、浮动题图异常降级、乱序答案、无答案段、批量入库部分失败与非法覆盖拦截。
2. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\server\documentExtractor.edge.test.ts`（8 用例）：15,000 层嵌套 MTEF 防栈溢出、255×255 截断矩阵、OLE2 环形 FAT/超大 DIFAT、非 MathType 回退、坏/加密 DOCX、关系 `%` 路径、>25MB 嵌图降级。
3. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\electron\clipboardFiles.edge.test.ts`（4 用例）：混合文件粘贴（中文/空格 `.docx` + `.exe` + >25MB + 0 字节 + 目录 + 失效路径）、`powershell.exe` `windowsHide: true` 与超时回退、`maxFiles: NaN/0/Infinity`、畸形 `FileNameW`/`file://`。
4. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\clipboardFiles.edge.test.ts`（5 用例）：输入框/编辑区粘贴文本不拦截 vs 文件放行、多 `useWindowFilePaste` 钩子防重与防误吞。
5. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\src\analytics\newFeatures.edge.test.ts`（6 用例）：5 套物理动态图示模板全极值/`NaN`/`Infinity` + SVG `viewBox`、`swingBeltFlight` 极值防护、`SideBySideContrastBoard` 空样本/超长标签、`subscribeAuthorizedSse` 畸形帧与取消订阅清理。
6. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\server\multiSubjectAndRuntime.edge.test.ts`（8 用例）：9 学科与未知学科回退 `physics`、多学科聚合边界、化学/数学校验器畸形输入、解法标签/平行班空态、SSE 断连零泄露与 `NaN` 清洗、`agyAcpClient` 隔离与异常清理。
7. `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\electron\plugins\runtimeAndZhixue.edge.test.ts`（4 用例）：`createSubmissionRecordQueue` 异常隔离与 `flush()`、`normalizeCalibrationLimit`、`standalone_commercial` 阻断、`zhixueAdapter` 切页 `StaleAnswerError`。

---

## 六、 Git Worktree 全景对比与合并风险决策表（只读盘点，未合并）

主工作区：`C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统`（`master` = `e7e601f`）。当前本机另挂有 **8 个附加 Worktree**：

| 分支名 | Worktree 绝对路径 | 公共祖先 | 领先/落后 `master` | 脏文件数 | 变更规模 | 核心内容与处理建议 |
|---|---|---|---|---:|---|---|
| `feat/swarm-token-optimization` | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-swarm-token-optimi-fce32b2e5c871830` | `66cfb71` | `+6 / -3` | 0 | 48 文件 (`+1696/-1225`) | **高风险架构分叉（切勿直接 `git merge`）**：包含 4 个降 Token 优化提交（`feb20cc` Prompt/Schema 压缩、`734b345` 图像缩放/WebP、`fd8cc8b` Prefix Caching 与遥测、`adb3923` 有效数字尾零守卫与 Responses 400），但同时包含 `0d1b115`（**冻结全部旧版批改流水线并强制仅走 NextGen 路由**）与 `53dfa61`（独立 NextGen 裁决重构）。与 `master` 独立提交存在 **21 个直接三路重叠文件**，与主工作区未提交改动存在 **10 个直接重叠文件**。**建议**：先提交当前主工作区已验收改动，再按主题 `cherry-pick` 纯降 Token 优化（`feb20cc`/`734b345`/`fd8cc8b`/`adb3923`），并对是否冻结旧流水线及 `53dfa61` vs `1299c10` 人工拍板。 |
| `swarm-pipeline-routing-d86bfc0c` | `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\f07540ed-6951-4802-a1c1-acc02e9ca5ac\swarm-pipeline-routing-d86bfc0c` | `66cfb71` | `+2 / -3` | 0 | 15 文件 (`+754/-209`) | 已合入 `feat/swarm-token-optimization`（对应 `fd8cc8b` + `adb3923`）；决策完成后可 `git worktree remove` 回收。 |
| `swarm-prompt-schema-2331a376` | `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\f07540ed-6951-4802-a1c1-acc02e9ca5ac\swarm-prompt-schema-2331a376` | `66cfb71` | `+1 / -3` | 0 | 4 文件 (`+158/-234`) | 已合入 `feat/swarm-token-optimization`（对应 `feb20cc`）；决策完成后可回收。 |
| `swarm-vision-crop-a2c5f1b8` | `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\f07540ed-6951-4802-a1c1-acc02e9ca5ac\swarm-vision-crop-a2c5f1b8` | `66cfb71` | `+1 / -3` | 0 | 7 文件 (`+227/-51`) | 已合入 `feat/swarm-token-optimization`（对应 `734b345`）；决策完成后可回收。 |
| `subagent-Multi-API---Rubric-Calibration-Engineer-self-c13df6d8` | `C:\Users\Yumemizuki\.gemini\antigravity\worktrees\2b4a1b41-f72c-437d-9e6b-eb23f9502301\subagent-Multi-API---Rubric-Calibration-Engineer-self-c13df6d8` | `1b56fd4` | `+1 / -33` | 68 | 10 文件 (`+1876/-84`) | 2026-11-18 历史子代理分支，核心能力已于 11-27 吸收进 `master`；确认无独有资产后可清理。 |
| `subagent-NextGen-Symbolic---Fast-Exit-Engineer-self-8ec1341f` | `C:\Users\Yumemizuki\.gemini\antigravity\worktrees\2b4a1b41-f72c-437d-9e6b-eb23f9502301\subagent-NextGen-Symbolic---Fast-Exit-Engineer-self-8ec1341f` | `1b56fd4` | `+1 / -33` | 69 | 9 文件 (`+5684/-8`) | 2026-11-18 历史子代理分支，已被 `master`（含 `1299c10`）取代；确认后可清理。 |
| `subagent-NextGen-UI---Calibration-UX-Engineer-self-b6d16890` | `C:\Users\Yumemizuki\.gemini\antigravity\worktrees\2b4a1b41-f72c-437d-9e6b-eb23f9502301\subagent-NextGen-UI---Calibration-UX-Engineer-self-b6d16890` | `1b56fd4` | `+1 / -33` | 75 | 4 文件 (`+2919/-690`) | 2026-11-18 历史子代理分支，核心 UI 已合入 `master`；确认后可清理。 |
| `subagent-Sharded-Storage---Pipeline-Engineer-self-4ed20618` | `C:\Users\Yumemizuki\.gemini\antigravity\worktrees\2b4a1b41-f72c-437d-9e6b-eb23f9502301\subagent-Sharded-Storage---Pipeline-Engineer-self-4ed20618` | `1b56fd4` | `+1 / -33` | 65 | 7 文件 (`+863/-132`) | 2026-11-18 历史子代理分支，分片存储与 `pauseAfterCount` 已合入 `master`；确认后可清理。 |

---

## 七、 遗留 P2 非阻断优化建议

1. **空态 `/analytics` 右侧主区引导增强（P2）**：空数据库下 `/analytics` 左侧显示「已批考题（0）」，右侧主区域留白较多，后续可补充空态引导插画卡片（复用 `src/assets/illustrations/empty-records.svg`）。
2. **`/history/:id` 左下角缩略图横滚条右缘轻度文字裁切（P2）**：长标题缩略图在深色画布内横向滚动可用，但默认视口右缘存在轻度文字裁切，后续可补充右侧渐隐遮罩提示可横向滚动。
3. **`api.log` KaTeX 字符度量日志噪音（P2）**：后端公式预检/渲染遇到 Unicode 字符 `'½'`、`'¯'`、`'″'` 时 KaTeX 仍输出 `No character metrics ... in style 'Main-Regular' and mode 'text'` 告警，后续可在公式规范化阶段映射为标准 LaTeX（如 `\frac{1}{2}`、`\bar{}`、`''`）或调整 KaTeX `strict: "ignore"` 配置。
4. **用户醒后建议操作顺序**：
   1. 复核本报告与当前主工作区 `git diff`，按特性拆分为原子 Commit 提交（严格排除 `.data/`、临时文件与 `.gitignore` 规则内文件）；
   2. 在真实登录态智学网/睿芽云页面抽测抓图、写分、提交与默认折叠态悬浮插件交互；
   3. 决定是否 `cherry-pick` `feat/swarm-token-optimization` 的降 Token 提交及清理 4 个 11-18 陈旧 `subagent-*` Worktree。
