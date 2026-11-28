# 衡准 · EquiGrade：子系统架构细则、契约现状与排障手册

> **按需阅读说明**：本文件承接自顶层 `AGENTS.md` 剥离的子系统实现细则、多批改链路协议、多学科与合规模式契约、文档导入/批切/学情报告模块及排障速查。**大改动必须同步更新本文件**，以防后续模型误判项目现状。

---

## 1. 四套批改链路架构细则与当前默认值

- **当前跨端默认开关（`shared/types.ts`）**：`DEFAULT_GRADING_WORKFLOW_VERSION = "stable"`、`DEFAULT_LARGE_QUESTION_WORKFLOW = "staged"`、`DEFAULT_STAGED_LAYOUT_ENGINE = "model_native"`、`DEFAULT_QUESTION_TYPE = "large"`、`DEFAULT_SUBJECT_ID = "physics"`。

### 1.1 NextGen 零先验墨迹分层统一引擎（`gradingWorkflowVersion="nextgen"`，`nextgen_v2`）
- **代码位置**：独立于 `server/nextgenGrading/`，统一覆盖大题与小题（产物标记 `nextgen_large` / `nextgen_small`），默认采用 `low` → `low` → `high` 思考梯度。
- **Stage 1（`nextgen_blind_perception`，由 `nextgenBlindPerceptionEnabled` 控制是否启用，默认开启）**：进入模型前经 `prepareStage1ContentViewport` 自动裁除大面积纯白外缘（无损映射坐标回原图）以放大有效手写像素；物理隔离参考答案与题干具体数值，采用命名轴对象 `{xmin, ymin, xmax, ymax}` 定位 `printedSlotBox` / `inkBoundingBox`（杜绝数组轴序漂移），逐区清点五层空间墨迹（`active` / `struck_out` / `overwritten` / `marginal_draft` / `printed_artifact`）并执行 `Tree-CoT` 公式结构拆槽；所有模式公理统一强制**独立穿透删除线剥离**与**同分早停不得跳过涂改剥离/全空划除清空**；大题与小题均免除子片段 `inkSegments[].box` 像素坐标心算（固定 `[0,0,0,0]`），纯白卷 1 次调用直接 `0` 分极速结卷（`isSheetConfirmedBlankByStage1`）。
- **一轮直评（`nextgenBlindPerceptionEnabled = false`）**：教师模型对照预处理答卷、题面与锁定评分标准直接判分；明确判分且无卷面风险时直接结卷。
- **双视野制图（`visualComposer.ts`）**：本地生成整页锚点和小问超清切片，修正空切及边界，保存可回放证据。
- **Stage 2 与 Stage 3（`inkReconciler.ts`）**：非空小问由教师模型依据卷面和评分标准独立判分。`detectTeacherReviewTriggers` 已移除本地符号强覆盖：仅当教师模型自身判为 `uncertain`、报告卷面/切图风险（`riskFlags`），或大题非满分小问存在 `unreadable` / `requiresReview` 采分点时，才对该小问请求扩视野复查。符号等价、有效数字和物理语义由教师模型判定。

### 1.2 稳定分阶段大题链路（默认 `largeQuestionGrading.ts`）
- **兼容字段说明**：`DEFAULT_GRADING_MODE` 与历史配置中的 `vision_direct` 为兼容字段名，当前大题默认分支实际调用 `gradeLargeQuestionStaged`，**严禁**因字段名误改回旧版单次整题视觉直批。
- **双定位引擎切换（`stagedLayoutEngine`）**：支持 **`model_native`（当前默认）**（多模态大模型原生视觉版面分析输出 `layoutBlocks` 并生成首轮定位索引图，免除外部 PaddleOCR 与 Bos Token）与 `paddleocr`（可选，整页 bbox 分块）。
- **两轮按需审验**：核验区块前先区分有效学生作答、扫描阴影/伪影与图像不可用（仅存在连续书写结构时才允许进入 `uncertain/unreadable`；确认无有效作答返回 `missing + no_effective_answer`，评分点仅保留 `synthetic_missing` 审计占位并跳过局部复核，直接 `0` 分完结）；全小问最终答案首轮均正确时走满分快速通道（免二轮调用）；若小问已绑定手写区块，即使未得出最终结论也必须推入评分点审验评定过程分；局部视觉复核（`directVisualReview.ts`）由教师模型直接返回 `final_answer_status`，不再由本地符号规则代判。

### 1.3 原生切片双路小题链路（`workflows.ts` / `smallQuestionGrading.ts`）
- 原生分空定位与局部高清切片（免 PaddleOCR） → **盲审 A**（纯客观字符转录，不透露参考答案）与 **挑刺 B**（对照参考答案审验等价性、有效数字与涂改）正交双路并发核验；初检全对且无风险走满分快速通道，仅在教师模型判定存在分歧、不确定或明确报告卷面风险时调起深度终审模型（High Reasoning Effort）。

### 1.4 大题无 OCR Responses Agent 链路（手动启用 `responsesAgentGrading.ts`）
- **适用边界**：仅用于手动启用的大题链路，Agent v1 只运行单一主 Agent，不派生子 Agent。
- **传输契约（`responsesAgentClient.ts`）**：必须请求 `/responses`，**严禁**回退 `/chat/completions`；固定 `store: false`，本地手动重放完整 output item（含 reasoning item 与 function-call `call_id`），不依赖 `previous_response_id`；`incomplete/failed` 整次作废。
- **视觉与护栏约束**：输入及只读局部放大工具切图统一为 WebP q90（答卷灰度增强，题干/标答保色）；工具严禁改分、写网页或提交。调用失败、工具越界/重复/超额或证据来源不真实时必须标 `needs_review`，严禁静默回退稳定链路；`backendGuardrailsEnabled` 默认开启时，`incorrect/missing` 可额外触发独立审验，关闭仅取消该项升级，不关闭证据坐标与计分安全校验。

---

## 2. 多学科底座、商用合规模式与扩展子系统现状

### 2.1 多学科基础底座（`shared/subjectPacks.ts`）
- 已内置 9 学科配置包（`physics` 默认、`math`、`chemistry`、`biology`、`chinese`、`english`、`history`、`politics`、`geography`），支持 5 种判分范式（`atomic_blank` / `stepwise_derivation` / `point_matching` / `visual_diagram` / `rubric_band_essay`）与 4 种计分聚合策略（`sum_points` / `any_k_cap` 任答 K 点封顶 / `best_of_paths` 互斥多解法择优 / `band_matrix`）。
- 渲染策略支持化学 `mhchem` 与行内公式自动识别；`server/nextgenGrading/` 内保留数学表达式与化学方程式校验模块（`mathExpressionVerifier.ts`、`chemistryVerifier.ts`）及多学科端到端回归测试（`server/multiSubjectFoundation.e2e.test.ts`）。

### 2.2 双运行模式与独立商用合规隔离（`shared/productMode.ts`）
- 支持 `full_internal`（默认，完整内嵌网阅工作台）与 `standalone_commercial`（独立商用合规模式：定位为「AI 证据级预判分 · 教师终审放行」，物理隔离第三方网阅连接器、DOM 注入、自动填分与自动点击提交）。
- 环境变量 `HENGZHUN_COMMERCIAL_MODE` / `HENGZHUN_PRODUCT_MODE` / `HENGZHUN_EDITION` 具备最高优先级锁定权；前后端与主进程三端联动守卫（`server/complianceGuard.ts`、`electron/complianceGuard.ts`、`src/CommercialComplianceWorkbench.tsx`），合规拦截统一返回 `E_COMMERCIAL_COMPLIANCE_BLOCKED`（HTTP 403）。

### 2.3 文档公式提取与整卷按题号批量导入
- **Word / PDF / 图片解析（`server/documentExtractor.ts`、`server/wordMath.ts`、`server/mathtypeMtef.ts`）**：支持解析 `.docx` 内嵌图片、OOXML OMML 公式以及纯 TypeScript OLE2 CFB / MathType MTEF v5（`Equation.DSMT4`）二进制公式转 LaTeX，避免行内公式小图挤占配图名额。
- **整卷按题号拆解与批量建标（`server/examPaperImporter.ts`）**：支持自然语言题号解析（如 `9、10、11、16`、`9-11、16`）、大小题型与分值自动推断、浮动插图视觉归属解析及批量模板创建；暴露 `POST /api/documents/extract`、`POST /api/documents/parse-paper`、`POST /api/templates/import-paper`。
- **系统剪贴板文件读取（`electron/clipboardFiles.ts`、`src/clipboardFiles.ts`）**：通过 `window.electronHost.readClipboardFiles` 支持直接粘贴本地图片/文档文件至题干与参考答案区。

### 2.4 批量 PDF/图像切题与本地加密脱敏（`server/batchSlicing/`、`server/piiAnonymizer.ts`）
- 挂载于 `/api/batch-slicing/*`（模板几何预检 `validate-template`、批次创建 `batches`、切片查询 `slices`、切片资源 `assets/:fileName`、加密脱敏映射查询 `pii-mapping`、匿名判分结果回填 `backfill`、批次删除）。
- 支持多页 PDF/图片按区域框（`region_boxes`）或页码映射（`page_mapping`）并行切题与页眉/指定区域打码；学生真实信息仅以 AES-256-GCM 加密落盘至本地 PII Vault（复用 `.data/master.key`），强制校验防止真实姓名/学号/考号泄露至外部公共载荷。

### 2.5 批后学情洞察、动态物理图与商业交付报告
- **学情分析引擎（`server/learningAnalytics.ts`、`src/LearningAnalyticsPage.tsx`、`src/analytics/`）**：支持班级共性错因聚簇、解题策略路径标签（Solution Approach Tags）、平行班批次切片与并列对比板（`BatchSliceSelector.tsx`、`SideBySideContrastBoard.tsx`）、课堂投屏弹窗与打印讲义导出（`electron/analyticsPdfExport.ts`、独立打印路由 `/analytics-print/:templateId/:mode`）。
- **参数化高中物理动态图模板库（`src/analytics/physicsDiagrams/`）**：内置 5 套可交互参数化物理模型模板——传送带（`conveyorBelt.ts`）、平抛/斜抛轨迹（`projectileArc.ts`）、磁场偏转（`magneticDeflection.ts`）、弹簧滑块耦合（`springBlockCoupling.ts`）与电磁导轨感应（`emRailInduction.ts`），由 `registry.ts` 的 `matchPhysicsDiagramTemplate` 基于题干与评分标准关键词自动推荐，并支持实时调参与课堂投屏展示。
- **商业交付报告导出（`server/reports/reportRoutes.ts`）**：挂载 `/api/templates/:id/reports/student-diagnosis/records`、`/api/templates/:id/reports/student-diagnosis`（逐生原图红框诊断单）与 `/api/templates/:id/reports/class-misconception-deck`（班级匿名错题投屏包）。

### 2.6 实时流式遥测与本地 AGY ACP 通道
- **实时流式遥测（`model_stream_telemetry`）**：通过 `GET /api/logs/stream` SSE 推送内存态实时推理/正文流进度，联动桌面端 `src/AmbientMonitorView.tsx`（`/ambient`）、`src/ambient/` 零空转实时监控视图与 `src/LogsObservatory.tsx`（`/logs`）。
- **本地 AGY ACP 通道（`server/agyAcpClient.ts`、`AGY_CLI_BASE_URL = "agy-cli://local"`）**：`outboundUrlPolicy.ts` 允许 `agy-cli://local` 与 `agy-cli://acp`；启动本地常驻 ACP 守护进程时强制挂载独立隔离 Profile 目录（`~/.hengzhun-agy`、`--include-default-customizations=false`、`--disable-telemetry`），并维护 5 分钟 TTL 的热备会话（`StandbySession`、`warmupAgyAcpDaemon()`）降低首字延迟；前端由 `src/ModelCredentialsHub.tsx` 统一管理多渠道凭据导入、批量解析与状态核验。

### 2.7 统一品牌与视觉资产体系
- **单源品牌资产生成（`scripts/generate-brand-assets.mjs`）**：统一生成并同步桌面端标识（`public/brand/hengzhun-mark.svg`、`hengzhun-wordmark-light.svg`、`hengzhun-wordmark-dark.svg`、`public/favicon.{svg,ico}`、`public/icons/icon-{192,512}.png`）、空态与报告插画（`src/assets/illustrations/*.svg`，含 `report-cover-crest.svg` 随安装包 `asarUnpack` 透出）以及 Windows NSIS 安装器图标与侧栏/顶栏位图（`build/icon.ico`、`build/installerHeader.bmp`、`build/installerSidebar.bmp`），确保桌面主窗、登录引导页、安装程序与导出报告品牌一致。

---

## 3. 桌面端站点适配器与界面复核细则

### 3.1 智学网与睿芽云自动化边界（`electron/plugins/`）
- **禁止伪造跳过**：仅 `capabilities.skip=true` 的通用/mock 适配器允许跳过当前答卷。
- **智学网（`zhixueAdapter.ts`）**：当前份未保存前禁用“下一份”；`src/ZhixueMockPage.tsx` 模拟页必须保持该约束，避免回归测试失真。现已引入 `MutationObserver` + 短间隔轮询（25ms 起步 / 30ms 步进）监听提交/切卷信号，并对同卡同源已校验图像做短时缓存（600ms）降低切卷延迟，防串卷三重校验不变。
- **睿芽云（`ruiyaAdapter.ts`）**：无独立“下一份”按钮，只能在逐小问分值、满分与总分全部匹配时写入，提交成功后等待站点自动装载下一份；普通“保存成功/提交成功”弹窗不等于批次完成。
- **流水线运行时与嵌入式视图（`electron/plugins/runtime.ts`、`electron/browserSession.ts`、`electron/main.ts`）**：内嵌视图关闭后台节流（`backgroundThrottling: false`）以防切页卡顿；`runtime.ts` 使用**轻量有序异步提交审计队列（`submissionRecordQueue`）**，将 `submitted_verified` 审计回写串行异步入队以不阻塞自动翻页热路径，并在暂停、停止、批次完成及异常收尾前强制 `flush()` 排空。目标网页内注入的浮动控制器（`#hengzhun-grading-plugin`）仅在 `full_internal` 模式下受设置页 `PluginUiPreferences`（显隐/折叠/位置）控制，默认处于折叠态（`defaultCollapsed: true`，仅占底部 38px 紧凑条带以避免遮挡阅卷页标注工具栏），在 `standalone_commercial` 模式下被 `isTargetPluginRuntimeBlocked` 彻底阻断；从 `standalone_commercial` 切回 `full_internal` 时，`electron/main.ts` 会通过 `attachEmbeddedBrowserSession` 动态重建并挂载内嵌视图，无需重启应用。
- **真实环境验收铁律**：Responses API 视觉/代理链路及智学网/睿芽云真实站点的提取、写分、提交、回读与翻页，必须在登录后的真实目标环境中验收；本地单测、mock 页或 HTTP 200 不等于真实链路验收通过。

### 3.2 界面自动化优先、试批改核查、路由全景与异常队列状态
- 首屏聚焦自动阅卷进展、AI 得分与并列卷面依据（原位展示局部超清切图、涂改扩视野图及采信有效作答/已忽略划改笔迹双态对照）；人工复核与改分表单默认收起，仅在教师主动展开时显示。
- 点击「开始批改」（含工作台工具栏与内嵌网页插件）统一弹出启动方式选择确认框，供教师确认选择「先试批改 5 份」（`pauseAfterCount: 5`，完成后平稳暂停供人工抽查给分情况）或「直接开始流水线批改」；服务端保留 `POST /api/templates/:id/calibrate-rubric` 兼容能力，工作台与模板详情页不再常驻样卷校准面板。
- 异常队列按最新处理状态筛选：本机确认 AI 无误或登记站点改分完成后离开待处理列表；仅保存建议分、尚未完成站点回写的记录继续保留，严禁伪称分数已回写站点或篡改原始 AI 记录。
- 批改流程图单源维护：`src/DesktopApp.tsx` 的 `CurrentGradingFlow` 现直接委托 `src/GradingFlowDemo.tsx` 与 `src/gradingFlowDemoModel.ts` 渲染，调整批改阶段顺序或文案须同步更新 `gradingFlowDemoModel.ts`。
- 桌面与辅助路由全景（`src/DesktopApp.tsx`、`src/main.tsx`）：桌面主路由含 `/`、`/jobs`、`/jobs/current`、`/jobs/new`、`/analytics`、`/analytics/:templateId`、`/templates`、`/templates/new`（支持 `?mode=paper` 整卷批量导入）、`/templates/:id`、`/history`、`/history/:recordId`、`/logs`、`/ambient`、`/models`、`/debug/browser`、`/debug/plugins`、`/settings`；独立入口路由含 `/analytics-print/:templateId/:mode`（学情讲义打印/PDF 导出）、`/zhixue-mock` 与 `/mock-grading`。
- 双前端现状：本地 Web 业务入口已下线（`main.tsx` 仅保留桌面端引导与测试页）；`src/App.tsx` 仅因 `src/DesktopApp.tsx` 复用其 `ResultDetail` / `ModelCallDetails` 等导出而保留，抽离前勿直接删除。

---

## 4. 网络代理、安全凭据、公式协议与分片存储细则

- **外呼代理策略（`server/outboundTransport.ts`）**：模型与 PaddleOCR 外呼默认直连；仅当 `HENGZHUN_MODEL_PROXY_URL` 显式设为合法 HTTP(S) 地址时走代理（设为空或 `direct` 均直连）。目标 URL 只校验 HTTP(S) 结构并禁止内嵌用户名/密码，不做本地私网 DNS/IP 拦截。
- **模型等待与重试（`server/modelRequestPolicy.ts`）**：流式 Chat Completions、Responses 与 ACP 按配置等待首段有效输出，推理、正文和工具调用参数的有效进展都会刷新后续计时。无输出的上限取配置值与 45 秒中的较小者，注释、心跳和空增量不会续期，每次流式尝试最多 15 分钟。非流式响应沿用配置的总时限，指定单次 HTTP 请求的学情教案路径只发一次。
- **重试触发与并发**：暂时性 HTTP、连接中断和阶段超时消耗同一个重试预算。HTTP 错误正文只作诊断，最多读取 500 毫秒和 8 KiB。暂时性失败以 0.5 秒起步指数退避并加入抖动，接受最多 15 秒的 `Retry-After`，更长的等待提示直接返回原错误。重试等待释放并发名额。鉴权、已知额度耗尽、HTTP 524、流式总时限和明确的截断结果直接失败。Chat Completions/ACP 对本地结构校验失败最多补一次纠正提示，计入同一预算。Responses 的传输重试重发当前轮完整输入，本地工具仅消费通过验证的完整轮次。任务停止会取消排队、读取和退避等待。
- **凭据存储、缓存与备份自愈（`server/configStore.ts`、`server/jsonFileCache.ts`）**：生产配置（含默认主模型、独立复核模型与不限数量的 `customEndpoints` 命名兼容渠道池，支持按批改步骤路由混搭不同服务商及 `agy-cli://local`）统一由 AES-256-GCM 加密存 `.data/model-config.enc.json` 并维护 `.data/config-backups/model-config.enc.bak.json` 原子备份与坏档隔离恢复；读取路径采用基于 `BigIntStats` 文件戳（size/mtimeNs/ctimeNs/ino）的内存缓存与 Windows 重试读写，前端仅回显脱敏摘要；本机 PaddleOCR 联调允许读取未跟踪的 `.data/paddleocr.token`（环境变量优先）；日志与持久化审计强制脱敏（支持 `Bearer`、`sk-`、`oc_sk_`、`AQ.`、`AIza` 脱敏，图片只记 MIME/字节数/SHA-256）。
- **历史账本按模板分片存储（`server/historyStore.ts`）**：顶层 `.data/history.json` 仅保存模板元数据索引与分片指针（`recordsShardFile`），真实业务模板的批改记录按模板独立落盘至 `.data/history-records/<templateId>.json` 增量写盘（采用原子写盘与备份恢复），同时无缝兼容旧版单体 `history.json` 自动读取与迁出。
- **LaTeX 传输协议（`shared/formulaProtocol.ts`）**：模型输出标准 LaTeX（JSON 字符串内双反斜杠转义，偶发单反斜杠由 `repairLatexJsonEscapes` 在 `JSON.parse` 前兜底修复；历史 `[[LATEX_BS]]` 仅作读取兼容），系统追加的公式编码安全协议不可被路由自定义提示词覆盖。

---

## 5. 全量常用命令、测试模式、活文档边界与排障速查

### 5.1 常用命令全表

| 命令 | 说明 |
|---|---|
| `npm run electron:dev` / `npm run electron:run` | 桌面端开发启动 / 运行已构建桌面端 |
| `npm run dev` (`dev:api` / `dev:web`) / `npm start` | 开发 Web 引导与测试页（动态端口）/ 直接启动本地后端服务（`tsx server/index.ts`） |
| `npm run build` / `build:server` / `build:electron` | 前端 / 后端 / Electron（含 preload & targetPreload esbuild）构建 |
| `npm run package:win` | 打包 Windows x64 安装包（输出于 `release/`） |
| `npx tsc -b` | 前端 + `shared` 类型检查 |
| `npx tsc -p tsconfig.server.json` / `tsconfig.electron.json` | `server` / `electron` 类型检查 |
| `npm test` / `npx vitest run` | 全量单元与集成测试 |
| `npm run test:smoke` | 生产构建产物与切片/接口端到端冒烟验证 |
| `npm run replay:cached-large` | 缓存大题真实样本回归重放 |
| `npm run analyze:model-latency` | 本地模型调用耗时与分阶段延迟分布分析 |
| `npm run benchmark:nextgen` / `benchmark:nextgen:large` | NextGen 疑难小题 / 代表性大题基准实测 |
| `npm run ui:inspect -- start --session <名>` | 后台无感 Electron UI 巡检（详见 `docs/background-ui-inspection.md`） |
| `node scripts/generate-brand-assets.mjs` | 重新生成统一 EquiGrade 品牌图标、SVG 标识与 Windows 安装器位图 |

### 5.2 活文档与历史文档边界（大改动必查）
- **4 份强制同步活文档**（任何大改动交付前必核对更新）：
  - `AGENTS.md`
  - `docs/architecture-and-invariants.md`
  - `README.md`
  - `docs/background-ui-inspection.md`
- **历史设计/研究档案**（如 `docs/multi-subject-expansion-proposal.md`、`docs/ai-agent-orchestration-plan.md`、`docs/commercial-positioning-and-first-deal-playbook.md`、`docs/research-and-commercialization-roadmap.md`、`docs/STABILITY_HOTFIXES_INDEX.md`）：仅作背景参考，**不得**当作当前实现现状的真源。

### 5.3 测试编写约定
- 本地存储测试使用临时目录 + 动态 `import("./historyStore.js")`（模块级读取 `APP_DATA_DIR`），参考 `server/historyStore.test.ts` 的 `withTempStore` 模式。
- 不为巨型容器文件（`DesktopApp.tsx` / `App.tsx`）硬写重型组件测试；将纯逻辑下沉至 `shared/` 或独立模块进行单测。

### 5.4 常见陷阱速查
- **模型调用报 `Unexpected token '<'`**：Base URL 漏写 `/v1`（或 Gemini 官方兼容端点漏写 `/v1beta/openai`），命中网页 HTML；系统需报可读的检查 Base URL 提示。
- **读取开发态运行日志**：`scripts/run-dev.mjs` 随机生成 API Token，调接口走 Vite 同源代理（`http://127.0.0.1:<web端口>/api/logs`）；持久化模型调用详情位于 `.data/history.json`（及分片 `.data/history-records/`）或 `grading-artifacts/`。
- **禁止硬编码 `localhost:5173`**：打包版无 Vite 开发端口，前端内部资源与接口一律使用同源相对路径或 IPC 桥。
