# 衡准 · 物理评分台：子系统架构细则、历史链路契约与排障手册

> **按需阅读说明**：本文件承接自顶层 `AGENTS.md` 剥离的子系统实现细则、多批改链路协议、站点适配器边界与常见排障速查。当你的任务涉及具体批改链路内部逻辑、Responses Agent 传输、站点自动化写分或本地存储测试时，请在动手前阅读对应章节。

---

## 1. 四套批改链路架构细则

### 1.1 NextGen 零先验墨迹分层统一引擎（`gradingWorkflowVersion="nextgen"`，`nextgen_v2`）
- **代码位置**：独立于 `server/nextgenGrading/`，统一覆盖大题与小题（产物标记 `nextgen_large` / `nextgen_small`），默认采用 `low` → `low` → `high` 思考梯度。
- **Stage 1（`nextgen_blind_perception`，由 `nextgenBlindPerceptionEnabled` 控制是否启用，默认开启）**：进入模型前经 `prepareStage1ContentViewport` 自动裁除大面积纯白外缘（无损映射坐标回原图）以放大有效手写像素；物理隔离参考答案与题干具体数值，采用命名轴对象 `{xmin, ymin, xmax, ymax}` 定位 `printedSlotBox` / `inkBoundingBox`（杜绝数组轴序漂移），逐区清点五层空间墨迹（`active` / `struck_out` / `overwritten` / `marginal_draft` / `printed_artifact`）并执行 `Tree-CoT` 公式结构拆槽；所有模式公理统一强制**独立穿透删除线剥离**与**同分早停不得跳过涂改剥离/全空划除清空**，严禁将穿透斜线与底层笔画机械拼合或保留全划除作废笔迹为错答；大题与小题均免除子片段 `inkSegments[].box` 像素坐标心算（固定 `[0,0,0,0]`），纯白卷 1 次调用直接 `0` 分极速结卷。
- **高效一轮直评路径（`nextgenBlindPerceptionEnabled = false`）**：适用于强推理多模态模型（如 `Gemini 4 Neon`）：跳过 Stage 1 独立盲审，直接将题目、参考答案、锁定评分标准与预处理答卷整图送入首轮直评（复用 `nextgen_rubric_judge` 路由及 `Direct-First` 提示词），一轮完成定位、空间墨迹分层与判分；后端在本地合成定位图、超清切片与符号预检后，通过 `detectDirectModeEscalations` 仅针对置信度 `< 0.85`、显式风险或涂改违例单空按需切出 4x 微距图拉起 Stage 3 复审（高置信度卷仅需 1 次模型调用，`nextgenAudit.blindPerceptionBypassed = true`）。
- **确定性双视野制图、空切自救、像素斜线初筛与多变量探针恒等预检（`visualComposer.ts` / `symbolicPrecheck.ts` / `symbolicEvaluator.ts`）**：本地 `sharp` 构建前景墨迹掩码 `inkMask`，大题自动按密度波谷外扩纠偏并提取 `inkRowBands`；全题型对切片执行真实前景墨迹核验与三段自救（单框转置试探 → 批次中位数先验 → 小题印刷横线槽位匹配），仍为空切时由代码直接写入 `cropEmptyOrMisaligned`；对选择题切片执行纯本地确定性斜线穿透/涂黑初筛（`analyzeChoiceCropStrikeThrough`）；合成全局锚点图与 `Lanczos3` 自适应超分局部切片；本地并行完成有效数字精度、科学计数法、根式有理化及零外部依赖多变量物理公式无理点采样恒等预检。仅当零涂改（含零 `suspectedStrikeThrough`）、零空切、`crystal_clear`（`confidence >= 0.90`）、零模糊候选且确定性预检精确命中时，非作图小题才可走 `stage1_exact_match_fast_exit` 1 步满分结卷（`fastFullCreditExit: true`）。
- **Stage 2（`nextgen_rubric_judge`）与去锚定同卷校准仲裁（`inkReconciler.ts`）**：双视野准则判分（支持大题等价物理建模、换元给分与得分不变性早停）。视觉共识时正常 2 步直结；凡复活 `struck_out` 作废笔迹、盲读非标答被改判 `correct`、存在得分敏感候选分歧、`heavy_alteration` 且盲读低置信度（`< 0.70`）未定、程序检出空切 `cropEmptyOrMisaligned`、或触发不依赖前序报 `struck_out` 的 `stroke_alteration_audit`（选择题出现非 `[A-F]` 异常字符或本地像素穿透斜线命中）时，自动按 `1.85x` 外扩切片并为小题非作图空位额外生成无损 PNG 最近邻像素微距 + 同卷他空笔迹校准拼版（`composeStrokeCalibrationCollage`），进入 **Stage 3（`nextgen_conflict_arbiter`）** 高思考预算终审（仲裁提示词仅传入脱敏观测值，Schema 强制先输出 `characterForensics` 逐字几何分解再生成 `resolvedExpression`）。

### 1.2 稳定分阶段大题链路（默认 `largeQuestionGrading.ts`）
- **兼容字段说明**：`DEFAULT_GRADING_MODE` 与历史配置中的 `vision_direct` 为兼容字段名，当前大题默认分支实际调用 `gradeLargeQuestionStaged`，**严禁**因字段名误改回旧版单次整题视觉直批。
- **双定位引擎切换（`stagedLayoutEngine`）**：支持 `paddleocr`（默认，整页 bbox 分块）与 `model_native`（多模态大模型原生视觉版面分析输出 `layoutBlocks` 并生成首轮定位索引图，免除外部 PaddleOCR 与 Bos Token）。
- **两轮按需审验**：核验区块前先区分有效学生作答、扫描阴影/伪影与图像不可用（仅存在连续书写结构时才允许进入 `uncertain/unreadable`；确认无有效作答返回 `missing + no_effective_answer`，评分点仅保留 `synthetic_missing` 审计占位并跳过局部复核，直接 `0` 分完结）；全小问最终答案首轮均正确时走满分快速通道（免二轮调用）；若小问已绑定手写区块，即使未得出最终结论也必须推入评分点审验评定过程分。
- **局部数值审验子集不变量（`workflows.ts` `reviewNumericFinalAnswers`）**：对比判定必须是**子集**——教师读出的数字 token 全部出现在审验结果中即放行，**严禁改回“完全相等”**（2026-08-15 历史教训：完全相等会因审验多读过程数字而误判冲突、误扣过程分）。

### 1.3 原生切片双路小题链路（`workflows.ts` / `smallQuestionGrading`）
- 原生分空定位与局部高清切片（免 PaddleOCR） → **盲审 A**（纯客观字符转录，不透露参考答案）与 **挑刺 B**（对照参考答案严查漏洞、有效数字与涂改）正交双路并发核验 → 本地物理等价与有效数字硬校验；各空全对走满分快速通道，初检分歧或疑点按需调起深度终审模型（High Reasoning Effort）。

### 1.4 大题无 OCR Responses Agent 链路（手动启用 `responsesAgentGrading.ts`）
- **适用边界**：仅用于手动启用的大题链路，Agent v1 只运行单一主 Agent，不派生子 Agent。
- **传输契约（`responsesAgentClient.ts`）**：必须请求 `/responses`，**严禁**回退 `/chat/completions`；固定 `store: false`，本地手动重放完整 output item（含 reasoning item 与 function-call `call_id`），不依赖 `previous_response_id`；`incomplete/failed` 整次作废。
- **视觉与护栏约束**：输入及只读局部放大工具切图统一为 WebP q90（答卷灰度增强，题干/标答保色）；工具严禁改分、写网页或提交。调用失败、工具越界/重复/超额或证据来源不真实时必须标 `needs_review`，严禁静默回退稳定链路；`backendGuardrailsEnabled` 默认开启时，`incorrect/missing` 可额外触发独立审验，关闭仅取消该项升级，不关闭证据坐标与计分安全校验。

---

## 2. 桌面端站点适配器与界面复核细则

### 2.1 智学网与睿芽云自动化边界（`electron/plugins/`）
- **禁止伪造跳过**：仅 `capabilities.skip=true` 的通用/mock 适配器允许跳过当前答卷。
- **智学网（`zhixueAdapter.ts`）**：当前份未保存前禁用“下一份”；`src/ZhixueMockPage.tsx` 模拟页必须保持该约束，避免回归测试失真。
- **睿芽云（`ruiyaAdapter.ts`）**：无独立“下一份”按钮，只能在逐小问分值、满分与总分全部匹配时写入，提交成功后等待站点自动装载下一份；普通“保存成功/提交成功”弹窗不等于批次完成。
- **真实环境验收铁律**：Responses API 视觉/代理链路及智学网/睿芽云真实站点的提取、写分、提交、回读与翻页，必须在登录后的真实目标环境中验收；本地单测、mock 页或 HTTP 200 不等于真实链路验收通过。

### 2.2 界面自动化优先、试批改核查与异常队列状态
- 首屏聚焦自动阅卷进展、AI 得分与并列卷面依据（原位展示局部超清切图、涂改扩视野图及采信有效作答/已忽略划改笔迹双态对照）；人工复核与改分表单默认收起，仅在教师主动展开时显示。
- 点击「开始批改」（含工作台工具栏与内嵌网页插件）统一弹出启动方式选择确认框，供教师确认选择「先试批改 5 份」（`pauseAfterCount: 5`，完成后平稳暂停供人工抽查给分情况）或「直接开始流水线批改」；服务端保留 `POST /api/templates/:id/calibrate-rubric` 兼容能力，工作台与模板详情页不再常驻样卷校准面板。
- 异常队列按最新处理状态筛选：本机确认 AI 无误或登记站点改分完成后离开待处理列表；仅保存建议分、尚未完成站点回写的记录继续保留，严禁伪称分数已回写站点或篡改原始 AI 记录。
- 双前端现状：本地 Web 业务入口已下线（`main.tsx` 仅保留桌面端引导与测试页）；`src/App.tsx` 仅因 `src/DesktopApp.tsx` 复用其 `ResultDetail` / `ModelCallDetails` 等导出而保留，抽离前勿直接删除。

---

## 3. 网络代理、安全凭据、公式协议与分片存储细则

- **外呼代理策略（`server/outboundTransport.ts`）**：模型与 PaddleOCR 外呼默认直连；仅当 `HENGZHUN_MODEL_PROXY_URL` 显式设为合法 HTTP(S) 地址时走代理（设为空或 `direct` 均直连）。目标 URL 只校验 HTTP(S) 结构并禁止内嵌用户名/密码，不做本地私网 DNS/IP 拦截。
- **模型等待与重试（`server/modelRequestPolicy.ts`）**：流式 Chat Completions、Responses 与 ACP 按配置等待首段有效输出，推理、正文和工具调用参数的有效进展都会刷新后续计时。无输出的上限取配置值与 45 秒中的较小者，注释、心跳和空增量不会续期，每次流式尝试最多 15 分钟。非流式响应沿用配置的总时限，指定单次 HTTP 请求的学情教案路径只发一次。
- **重试触发与并发**：暂时性 HTTP、连接中断和阶段超时消耗同一个重试预算。HTTP 错误正文只作诊断，最多读取 500 毫秒和 8 KiB。暂时性失败以 0.5 秒起步指数退避并加入抖动，接受最多 15 秒的 `Retry-After`，更长的等待提示直接返回原错误。重试等待释放并发名额。鉴权、已知额度耗尽、HTTP 524、流式总时限和明确的截断结果直接失败。Chat Completions/ACP 对本地结构校验失败最多补一次纠正提示，计入同一预算。Responses 的传输重试重发当前轮完整输入，本地工具仅消费通过验证的完整轮次。任务停止会取消排队、读取和退避等待。
- **凭据存储、多渠道端点池与联调边界**：生产配置（含默认主模型、独立复核模型与不限数量的 `customEndpoints` 命名兼容渠道池，支持按批改步骤路由混搭不同服务商）统一由 AES-256-GCM 加密存 `.data/model-config.enc.json`，前端仅回显脱敏摘要；本机 PaddleOCR 联调允许读取未跟踪的 `.data/paddleocr.token`（环境变量优先）；日志与持久化审计强制脱敏（支持 `Bearer`、`sk-`、`oc_sk_`、`AQ.`、`AIza` 脱敏，图片只记 MIME/字节数/SHA-256）。
- **历史账本按模板分片存储（`server/historyStore.ts`）**：顶层 `.data/history.json` 仅保存模板元数据索引与分片指针（`recordsShardFile`），真实业务模板的批改记录按模板独立落盘至 `.data/history-records/<templateId>.json` 增量写盘，同时无缝兼容旧版单体 `history.json` 自动读取与迁出。
- **LaTeX 传输协议（`shared/formulaProtocol.ts`）**：模型输出标准 LaTeX（JSON 字符串内双反斜杠转义，偶发单反斜杠由 `repairLatexJsonEscapes` 在 `JSON.parse` 前兜底修复；历史 `[[LATEX_BS]]` 仅作读取兼容），系统追加的公式编码安全协议不可被路由自定义提示词覆盖。

---

## 4. 全量常用命令、测试模式与排障速查

### 4.1 常用命令全表

| 命令 | 说明 |
|---|---|
| `npm run electron:dev` / `npm run electron:run` | 桌面端开发启动 / 运行已构建桌面端 |
| `npm run dev` (`dev:api` / `dev:web`) | 开发 Web 引导与测试页（动态端口） |
| `npm run build` / `build:server` / `build:electron` | 前端 / 后端 / Electron 构建 |
| `npm run package:win` | 打包 Windows x64 安装包 |
| `npx tsc -b` | 前端 + `shared` 类型检查 |
| `npx tsc -p tsconfig.server.json` / `tsconfig.electron.json` | `server` / `electron` 类型检查 |
| `npm test` / `npx vitest run` | 全量单元测试 |
| `npm run benchmark:nextgen` / `benchmark:nextgen:large` | NextGen 疑难小题 / 代表性大题基准实测 |
| `npm run ui:inspect -- start --session <名>` | 后台无感 Electron UI 巡检（详见 `docs/background-ui-inspection.md`） |

### 4.2 测试编写约定
- 本地存储测试使用临时目录 + 动态 `import("./historyStore.js")`（模块级读取 `APP_DATA_DIR`），参考 `server/historyStore.test.ts` 的 `withTempStore` 模式。
- 不为巨型容器文件（`DesktopApp.tsx` / `App.tsx`）硬写重型组件测试；将纯逻辑下沉至 `shared/` 或独立模块进行单测。

### 4.3 常见陷阱速查
- **模型调用报 `Unexpected token '<'`**：Base URL 漏写 `/v1`（或 Gemini 官方兼容端点漏写 `/v1beta/openai`），命中网页 HTML；系统需报可读的检查 Base URL 提示。
- **读取开发态运行日志**：`scripts/run-dev.mjs` 随机生成 API Token，调接口走 Vite 同源代理（`http://127.0.0.1:<web端口>/api/logs`）；持久化模型调用详情位于 `.data/history.json` 或 `grading-artifacts/`。
- **禁止硬编码 `localhost:5173`**：打包版无 Vite 开发端口，前端内部资源与接口一律使用同源相对路径或 IPC 桥。
