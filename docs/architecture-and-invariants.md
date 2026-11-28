# 衡准 · EquiGrade：子系统架构细则、契约现状与排障手册

> **按需阅读说明**：本文件承接自顶层 `AGENTS.md` 剥离的子系统实现细则、多批改链路协议、多学科与合规模式契约、文档导入/批切/学情报告模块及排障速查。**大改动必须同步更新本文件**，以防后续模型误判项目现状。

---

## 1. 批改链路架构细则（NextGen 为唯一现役引擎；老链路全部废弃禁调）

> [!CAUTION]
> **老链路退役铁律**：除 **1.1 NextGen 统一引擎（`server/nextgenGrading/`）** 外，以下所有旧版批改链路（1.2 稳定分阶段大题链路 `server/largeQuestionGrading.ts` / `server/directVisualReview.ts` / `server/modelNativeLayout.ts`、1.3 原生切片双路小题链路 `server/smallQuestionGrading.ts` / `server/robustPartitionedCrop.ts`、1.4 大题无 OCR Responses Agent 链路 `server/responsesAgentGrading.ts` / `server/responsesAgentClient.ts` 以及 `server/workflows.ts` 中的历史直批与提取式兜底）**已全部正式标记为已废弃（`@deprecated`），严禁做任何进一步改动和调用**。运行时 `gradeStudentAnswer` 与 `configStore` 已强制统一收敛至 NextGen 链路，直接调用老链路入口将立即抛出废弃阻断异常。

### 1.1 NextGen 零先验墨迹分层统一引擎（唯一现役，`gradingWorkflowVersion="nextgen"`，`nextgen_v2`）
- **代码位置**：独立于 `server/nextgenGrading/`，统一覆盖大题与小题（产物标记 `nextgen_large` / `nextgen_small`），默认采用 `low` → `low` → `high` 思考梯度。
- **Stage 1（`nextgen_blind_perception`，由 `nextgenBlindPerceptionEnabled` 控制是否启用，默认开启）**：进入模型前经 `prepareStage1ContentViewport` 自动裁除大面积纯白外缘（无损映射坐标回原图）以放大有效手写像素；物理隔离参考答案与题干具体数值，采用命名轴对象 `{xmin, ymin, xmax, ymax}` 定位 `printedSlotBox` / `inkBoundingBox`（杜绝数组轴序漂移），逐区清点五层空间墨迹（`active` / `struck_out` / `overwritten` / `marginal_draft` / `printed_artifact`）并执行 `Tree-CoT` 公式结构拆槽；所有模式公理统一强制**独立穿透删除线剥离**与**同分早停不得跳过涂改剥离/全空划除清空**，严禁将穿透斜线与底层笔画机械拼合或保留全划除作废笔迹为错答；大题与小题均免除子片段 `inkSegments[].box` 像素坐标心算（固定 `[0,0,0,0]`），纯白卷 1 次调用直接 `0` 分极速结卷。
- **高效一轮直评路径（`nextgenBlindPerceptionEnabled = false`）**：适用于强推理多模态模型（如 `Gemini 4 Neon`）：跳过 Stage 1 独立盲审，直接将题目、参考答案、锁定评分标准与预处理答卷整图送入首轮直评（复用 `nextgen_rubric_judge` 路由及 `Direct-First` 提示词），一轮完成定位、空间墨迹分层与判分；后端在本地合成定位图、超清切片后，通过 `detectDirectModeEscalations` 仅针对置信度 `< 0.85`、显式风险或涂改违例单空按需切出 4x 微距图拉起 Stage 3 复审（高置信度卷仅需 1 次模型调用，`nextgenAudit.blindPerceptionBypassed = true`）。
- **确定性双视野制图、空切自救与像素斜线初筛（`visualComposer.ts`）**：本地 `sharp` 构建前景墨迹掩码 `inkMask`，大题自动按密度波谷外扩纠偏并提取 `inkRowBands`；全题型对切片执行真实前景墨迹核验与三段自救（单框转置试探 → 批次中位数先验 → 小题印刷横线槽位匹配），仍为空切时由代码直接写入 `cropEmptyOrMisaligned`；对选择题切片执行纯本地确定性斜线穿透/涂黑初筛（`analyzeChoiceCropStrikeThrough`）；合成全局锚点图与 `Lanczos3` 自适应超分局部切片。**所有非空白作答的数学等价、有效数字、单位与对错均彻底由教师模型自主裁定**，本地不再注入或强制执行 `symbolicPrecheck` 符号/精度硬性校验，也不替教师模型直接发满分。
- **Stage 2（`nextgen_rubric_judge`）与去锚定同卷校准仲裁（`inkReconciler.ts`）**：双视野准则判分（支持大题等价物理建模、换元给分与得分不变性早停）。视觉共识时正常 2 步直结；仅基于纯视觉门禁按需触发 Stage 3（凡复活 `struck_out` 作废笔迹、Stage 2 推翻 Stage 1 视觉读数改判 `correct`、Stage 1 报告低置信竞争候选或 `heavy_alteration`、程序检出空切 `cropEmptyOrMisaligned`、选择题出现域外异常字符或本地像素穿透斜线命中、或教师模型显式标定 `uncertain`/视觉风险时），自动按 `1.85x` 外扩切片并为小题非作图空位额外生成无损 PNG 最近邻像素微距 + 同卷他空笔迹校准拼版（`composeStrokeCalibrationCollage`），进入 **Stage 3（`nextgen_conflict_arbiter`）** 终审（仲裁提示词仅传入脱敏观测值，Schema 强制先输出 `characterForensics` 逐字几何分解再生成 `resolvedExpression`）。

### 1.2 【已废弃 · 禁止改动与调用】稳定分阶段大题链路（`largeQuestionGrading.ts` / `directVisualReview.ts` / `modelNativeLayout.ts`）
- **退役状态**：已正式废弃并在运行时禁止调用，仅保留静态历史契约归档以备查阅历史账本字段；禁止对该链路做任何功能新增、参数调优或生产调用。
- **兼容字段说明**：`DEFAULT_GRADING_MODE` 与历史配置中的 `vision_direct` 为兼容字段名，仅保留用于历史账本反序列化。
- **双定位引擎切换（历史归档）**：原支持 `paddleocr` 与 `model_native`。
- **两轮按需审验（历史归档）**：原大题分阶段核验逻辑。

### 1.3 【已废弃 · 禁止改动与调用】原生切片双路小题链路（`smallQuestionGrading.ts` / `robustPartitionedCrop.ts`）
- **退役状态**：已正式废弃并在运行时禁止调用，禁止进一步改动。原盲审 A / 挑刺 B / 深度终审 C 双路小题能力已全面由 NextGen 统一引擎取代。

### 1.4 【已废弃 · 禁止改动与调用】大题无 OCR Responses Agent 链路（`responsesAgentGrading.ts` / `responsesAgentClient.ts`）
- **退役状态**：已正式废弃并在运行时禁止调用（含 `/api/models/test` 的 `agent` 模式连接测试），禁止进一步改动，仅保留历史审计字段反序列化兼容。

---

## 2. 多学科底座、商用合规模式与扩展子系统现状

### 2.1 多学科模块化 Pika 知识库与统一引擎（`shared/subjectPacks/`、`server/nextgenGrading/verifiers/`）
- **模块化 Pika 注册中心（`shared/subjectPacks.ts` 兼容门面 + `shared/subjectPacks/{types,registry}.ts` + `packs/*.ts`）**：内置全部 9 学科独立配置包（`physics` 黄金默认包、`math`、`chemistry`、`biology`、`chinese`、`english`、`history`、`politics`、`geography`），支持 5 种评分范式（`atomic_blank` / `stepwise_derivation` / `point_matching` / `visual_diagram` / `rubric_band_essay`）与 4 种计分聚合策略（`sum_points` / `any_k_cap` 任答 K 点封顶 / `best_of_paths` 互斥多解法择优 / `band_matrix` 分档矩阵）。
- **单科防污染动态提示词装配（`shared/modelPrompts.ts`）**：按 `(subject, gradingParadigm)` 动态装配 `L0 通用视觉取证内核 + L1 范式协议 + L2 单科 Pika 公理`，严格隔离其余 8 科规则；默认/缺省物理路由与既有物理提示词保持 100% 向后兼容。
- **确定性计分权威与分档扣分（`server/gradingEngine.ts`）**：在物理旧模板 100% 向后兼容前提下，显式多学科/v3 Rubric 严格执行 `process_required`（禁止抄结论短路满分）、`any_k_cap`、`best_of_paths`、`band_matrix` 档位区间一致性校验、`GlobalDeductionRule` 确定性扣分与封顶（`word_count_shortfall` 兼容固定 `deductAmount` 与阶梯 `stepWords`/`deductPerStep` 及 `floorCapWords`/`floorCapMaxScore`、`missing_title`、`typo_per_char`、`off_topic_cap`）、`subquestionScoreCaps`、`pointScoreCaps`（严格 `Math.min` 上限截断、绝不抬分）及显式多学科 `satisfied` 部分分透传。
- **可插拔 8 科确定性校验器插件（`server/nextgenGrading/verifiers/`）**：通过 `registry.ts` 默认挂载数学/化学/生物/语文/英语/历史/政治/地理 8 科独立插件（保留历史 `mathExpressionVerifier.ts`、`chemistryVerifier.ts` 兼容模块），`physics` 刻意保持未注册以确保物理评判彻底由教师模型自主裁定、零局部覆写；NextGen 链路在调用主观审计前经 `buildDeduplicatedActiveTranscription` 去重，杜绝 `observedAnswer` 与 `active inkSegments` 双倍拼接。
- **五大范式感知、视觉预处理与冲突触发器（`server/nextgenGrading/`）**：`rubric_band_essay` 自动跳过 Stage 1 逐字盲读直入整图锚点分档以防长文 Token 截断；`visualComposer.ts` 支持 `grid_800` / `four_line_english` 彩色格线衰减与禁用过紧裁边，作图题（`visual_diagram`）禁用选择题斜线滤镜，选择题支持动态 `choiceDomainPattern`（`A-G` / `T/F`）；新增 `keypoint_hallucination_audit`、`band_score_inconsistency`、`word_count_threshold_audit` 三类多学科冲突触发器，并在 Stage 3 高置信明确结案后收敛残留复核态。
- **多学科渲染与自动化端到端评测闭环**：渲染层支持化学 `mhchem` 与行内公式自动识别；提供多学科真实端到端评测脚本 `scripts/eval-multi-subject.ts`、独立分层视觉评测夹具库 `test-fixtures/multi-subject-visual/`（严格隔离合成 Dev 与未见 Holdout）及核心架构/端到端回归测试（`server/nextgenGrading/multiSubjectCoreArch.test.ts`、`server/multiSubjectFoundation.e2e.test.ts`）。
- **全学科全套前后端与桌面交互逻辑适配（`shared/multiSubjectHelpers.ts`、`server/multiSubjectRequest.ts`、`src/MultiSubjectComponents.tsx`）**：
  - **建标与整卷导入 API 透传与自动识别**：`POST /api/rubrics/structure`、`POST /api/documents/parse-paper`（兼容别名 `POST /api/templates/parse-paper`）与 `POST /api/templates/import-paper` 全量支持可选 `subject`（9 科 + `"auto"` 确定性自动识别，存疑时安全回落 `physics` 并在 `warnings` 提示核对）、`gradeLevel`、`gradingParadigm`（5 大范式 + `"auto"`）与 `paperStyle`（含 `plain`/`diagram_sheet` 别名归一化）以及整卷单题覆盖；未传字段的旧客户端 100% 保持原版默认物理零退化路径。
  - **模板元数据零破坏扩展**：`GradingTemplateSummary` 增量返回 `subject` / `gradingParadigm` / `paperStyle`（`historySqliteStore.ts` 从 `rubric_json` 轻量投影，零 SQLite 迁移、旧物理模板缺省优雅展示为「物理」）。
  - **全范式桌面端可视化闭环**：`/templates` 支持按学科筛选与学科/评分方式徽标展示；`/templates/new` 与 `/templates/:id` 内置学科↔评分方式联动选择器与按需答题纸样式选择（作文方格纸/英语横线纸/底图作图区），无需手改 JSON 即可调整学科与范式并透传至 `/api/rubrics/refine` 与保存接口；`/templates/new?mode=paper` 支持整卷学科选择与单题学科/范式微调；`SubquestionPolicyBar` 与 `ResultDetail` 动态展示过程必检、多解法择优路径、任答 K 点封顶、分档作文矩阵表与全局扣分明细，全部公式与文本渲染严格传递 `subject` 防文科误渲染，并完整覆盖 `[data-theme="dark"]` 液态玻璃暗色对比度契约。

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

### 2.5 批后学情洞察（Deep Diagnosis V3）、动态物理图与商业交付报告
- **学情分析三核融合引擎（`EquiGrade Deep Diagnosis V3`，`server/learningAnalytics.ts`、`server/learningAnalytics/*`、`shared/learningAnalyticsTypes.ts`）**：
  - 保留既有 L1/L2 路由、SSE 契约与 v2 旧缓存读兼容，增量引入 `schemaVersion: 2 | 3` 与可选字段 `deepDiagnosis?: DeepCohortDiagnosisV3`（及 L1 确定性增强字段 `crossSubquestionDependencies`、`sameScoreDivergentClusters`、`sampleQualitySignals`、`subjectId`、`gradingParadigm`）。
  - 模块化架构解耦落盘于 `server/learningAnalytics/`：`deterministicProber.ts`（双侧 Fisher 精确检验 + 零变异保护、同分异因 2-Medoid 拆群、历史合空总分守恒、噪声/白卷/拆空迁移质量信号、规范高失分主问槽位）、`contrastivePairer.ts`（四类严格 `recordIdA !== recordIdB` 零自配对跨卷对比构建器，小题优先高频错答簇）、`deepDiagnosisEngine.ts`（短编号账本 + 主动反例证伪审计 `CONFIRMED / REFINED / FALSIFIED / INSUFFICIENT_EVIDENCE` + 课堂作战图与分层换参微练合成，只读消费 `shared/subjectPacks.ts` `resolveRubricProfile` 适配多学科，单点路由提示词注册于 `shared/modelPrompts.ts`）、`evidenceGate.ts`（确定性反幻觉水合闸门、读写双向净词与零内部枚举过滤、平行班切片确定性成员投影 `projectDeepDiagnosisToSlice`）。
  - 同步根治多变量答案 `buildWrongAnswerClusterKey` 截断碰撞与分班切片丢弃 `evidenceEdition` 问题；公式与净词清洗统一收口于 `shared/analyticsProse.ts` 与 `server/learningAnalyticsProse.ts`（含中文下标 `v_共` → `v_{\text{共}}` 规范化、防 `\frac` 截断与判分审计词剥离）。
- **前端学情工作台、对比投屏与打印导出（`src/LearningAnalyticsPage.tsx`、`src/analytics/`）**：
  - 新增 `DeepDiagnosisView.tsx` / `deepDiagnosis.css` 呈现可靠度与诚实弃权边界条、深度认知发现（区分表面失误与深层心智模型）、隐性分层与跨问链路、分层换参变式微练；`SideBySideContrastBoard.tsx` 优先消费零自配对 `deepDiagnosis.contrastPairs`（支持同分异因与左错右优双模式，旧 v2 平滑回退）；`ProjectorModals.tsx` 采用纯 CSS + 原生 `<img>` 光学裁切与真实样本池解析（彻底杜绝 `score: 0` 假样本与 Electron 离屏画布白图）；所有公式严格经既有 `PedagogicalMathProse.tsx` 渲染。
  - `BatchSliceSelector.tsx` 联动 V3 子集投影重算；`HandoutExporters.ts` 与独立打印路由 `/analytics-print/:templateId/:mode`（`AnalyticsPrintReportPage.tsx`、`electron/analyticsPdfExport.ts`）同步支持 V3 教师详案与学生无答案微练单，并将新增锚点/对比切图全量纳入 `waitForDomImageReady` → `dataset.pdfReady = "true"` 握手链。
- **参数化高中物理动态图模板库（`src/analytics/physicsDiagrams/`）**：内置 5 套可交互参数化物理模型模板——传送带（`conveyorBelt.ts`）、平抛/斜抛轨迹（`projectileArc.ts`）、磁场偏转（`magneticDeflection.ts`）、弹簧滑块耦合（`springBlockCoupling.ts`）与电磁导轨感应（`emRailInduction.ts`），由 `registry.ts` 的 `matchPhysicsDiagramTemplate` 基于题干与评分标准关键词自动推荐，并受多学科门控约束（仅 `subject === "physics"` 或兼容未标注物理题挂载）。
- **商业交付报告导出（`server/reports/reportRoutes.ts`、`studentDiagnosisReport.ts`、`classMisconceptionDeck.ts`、`reportCommon.ts`）**：挂载 `/api/templates/:id/reports/student-diagnosis/records`、`/api/templates/:id/reports/student-diagnosis`（逐生原图红框诊断单，透传 V3 深度机理/隐性分层/分层微练替代静态模板）与 `/api/templates/:id/reports/class-misconception-deck`（班级匿名错题投屏包，优先消费零自配对 `contrastPairs` + 双重零 PII 护栏与离线 `renderOfflineMathHtml` 零裸露 LaTeX 渲染）。

### 2.6 实时流式遥测与本地 AGY ACP 通道
- **实时流式遥测（`model_stream_telemetry`）**：通过 `GET /api/logs/stream` SSE 推送内存态实时推理/正文流进度，联动桌面端 `src/AmbientMonitorView.tsx`（`/ambient`）、`src/ambient/` 零空转实时监控视图与 `src/LogsObservatory.tsx`（`/logs`）。
- **本地 AGY ACP 通道（`server/agyAcpClient.ts`、`server/agyAcpPool.ts`、`server/agyAcpHealth.ts`、`AGY_CLI_BASE_URL = "agy-cli://local"`）**：`outboundUrlPolicy.ts` 允许 `agy-cli://local` 与 `agy-cli://acp`；启动本地常驻 ACP 守护进程时强制挂载独立隔离 Profile 目录（`~/.hengzhun-agy`、`--include-default-customizations=false`、`--disable-telemetry`），经 `buildSanitizedAgyAcpEnv()` 大小写无关剥离宿主可能注入的 `AGY_ACP_FORCE_FILE_STORAGE` / `SSH_CONNECTION` / `SSH_CLIENT` / `SSH_TTY` / `GEMINI_HOME`（不污染父进程 `process.env`，防止 `agy.exe` 误判 SSH 环境而跳过 Windows Credential Manager 本地凭据）；内置可配置多槽位预热会话池（默认 `HENGZHUN_AGY_POOL_SIZE=3`、5 分钟 TTL、`warmupAgyAcpDaemon()` 并发补仓、模型感知优先选槽）与常驻守护监督器（周期保活 `runAgyAcpHealthCheck()`、崩溃指数退避自动拉起、熔断降级及只读健康端点 `GET /api/health/agy-acp` / `getAgyAcpDaemonStatus()`）；CLI 评测脚本退出前统一调用 `shutdownAgyAcpDaemon()` 释放常驻守护进程与池内会话；前端由 `src/ModelCredentialsHub.tsx` 统一管理多渠道凭据导入、批量解析与状态核验。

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
- **历史账本 SQLite WAL 存储与冷热物理拆表（`server/historyStore.ts`、`server/historySqliteStore.ts`、`server/historyMigration.ts`、`server/historyPayloadCodec.ts`）**：底层采用 Node.js 原生 `node:sqlite`（WAL 模式）落地至 `.data/history.sqlite`，包含 `history_meta`（O(1) 单调 `revision` + `PRAGMA data_version`）、`rubric_snapshots`（SHA-256 去重）、`templates`、`records`（预投影摘要与首屏轻量详情 + 单调 `seq` 顺序保真）与 `record_heavy_payloads`（冷表物理隔离 `modelCalls`、`ocrAudit.rawJsonl`/`markdownText` 与 `responsesAgentAudit.*.rawResponse`）。首次打开自动在事务中无损迁移旧版 `.data/history.json` 及 `.data/history-records/*.json` 并**原地只读保留原 JSON 作为安全备份**；同时维护在线热备 `.data/history-backups/history.sqlite.bak` 与坏库隔离（`.data/history-quarantine/`）双路径恢复（优先热备恢复，次选从只读旧 JSON 重建，写路径遇坏库严禁覆盖）。HTTP 层新增 `GET /api/history-overview`、`GET /api/history-records/:id/audit-detail`，并扩展 `GET /api/history-records`（支持 `?recordId=&light=1`、`?summary=true&dedupeRubrics=1`、`?templateId=`、`?offset=`）与 `GET /api/templates/:id?includeRecords=0|summary|1`；前端配套 `src/historyRecordsService.ts`、`src/recordDetailCache.ts`、`src/answerImage.ts`、`src/useVirtualHistoryList.ts` 提供跨路由 `revision` 缓存、0ms SWR 切换、相邻预取与折叠态真懒挂载。
- **LaTeX 传输协议与全系统四层统一公式渲染架构（不可回退不变量）**：
  - **协议与词法层（`shared/formulaProtocol.ts`、`shared/analyticsProse.ts`）**：模型输出标准 LaTeX（JSON 字符串内双反斜杠转义，偶发单反斜杠及控制字符损坏统一由 `repairLatexJsonEscapes` / `restoreDamagedLatexCommands` 单真源词典兜底修复，严保 `aligned`/`cases`/`matrix` 内部换行 `\\`；历史 `[[LATEX_BS]]` 仅作读取兼容；系统追加的公式编码安全协议不可被路由自定义提示词覆盖）。`tokenizeFormulaText` / `splitFormulaTextBlocks` 先隔离围栏与行内代码、防护货币（`$10`/`$5.50 ~ $12.80`）与 `snake_case` 标识，**严禁在首个未闭合 `$` 处 `break` 短路后续合法公式**，并在 `streaming: true` 时将末尾未闭合公式柔化为 `math-pending` 态。文本截断必须使用支持 `$`/`$$`/`\(...\)`/`\[...\]` 的 `truncateMathSafeProse`（禁止对含公式文本直接 `.slice()`）；`unescapeAnalyticsLineBreaks` 负责将历史实作文本中的字面 `\n` 折行还原（同时保护 `\neq`/`\nu`/`\nabla`/`\notin`/`\nless` 等合法命令）。
  - **归一化与三级容错编译层（`shared/formulaNormalizer.ts`、`src/math.ts`）**：前后端及离线导出共用单真源归一化与三级 KaTeX 编译（先恢复受损控制字符再 `.trim()`、全域加载 `katex/contrib/mhchem` 支持 `\ce`/`\pu`、保护 `aligned*`/`f^*(x)`/`\operatorname*`、排除日期/比值/复合单位/`and/or`/`snake_case_id` 误转分式或下标、三级容错失败后降级为**零红字、无 `.katex-error` 节点**的可读数学文本）。**所有服务端公式校验与离线导出入口（`server/formulaValidation.ts`、`server/learningAnalyticsProse.ts`、`server/reports/reportCommon.ts`、`src/analytics/HandoutExporters.ts`）必须加载 `mhchem` 并严禁 `throwOnError: false` 泄漏红色错误 DOM**；Word/OMML 与 MathType MTEF 转换器（`server/wordMath.ts`、`server/mathtypeMtef.ts`、`server/documentExtractor.ts`）对多行/矩阵 OMML 自动以 `$$...$$` 包裹并禁止输出 KaTeX 非内置命令（如 `\utilde`/`\overbracket`）。
  - **安全 Markdown + LaTeX AST 与组件选型红线（`shared/richFormulaAst.ts`、`src/Formula.tsx`、`src/analytics/PedagogicalMathProse.tsx`）**：富文本与 Markdown 管线采用「先原子掩码保护公式与代码块，再解析 Markdown 及公式感知 GFM 表格（单元格 `|` 不劈裂 `$|v|$` / `$\|\vec{a}\|$`，纯 React 节点渲染天然防 XSS）」。组件选型红线：
    - `RichFormulaText`：用于 AI 讲解、评语、推理链（支持 `streaming`）、含 Markdown/表格的试题正文与学情分析；
    - `MathText`（默认不启 `formulaByDefault`）/`Formula`：`formulaByDefault` **仅允许用于纯公式/答案槽位**，严禁传给长中文散文或日志元数据芯片（`model`/`routeKey`/`durationMs` 等）；多候选答案须按条分项渲染，严禁用 `" / "` 拼接后送入公式组件；业务页面须透传 `rubric.subject` 以启用学科渲染策略；
    - `PedagogicalMathProse` / `ChalkboardFormula`：底层合流统一引擎，`splitChalkboardLines` 保护 `cases`/`matrix`/`array` 环境内 `\\`。
  - **统一排版样式与字体预热红线（`src/formula.css`、`src/main.tsx`）**：
    - `src/formula.css` 必须在 `src/main.tsx` 现有业务样式之后导入，且在入口预热 `KaTeX_Main`/`KaTeX_Math`/`KaTeX_Size1`/`KaTeX_Size2` 消除首屏 `font-display: block` 引发的数字与运算符 FOIT 隐身；
    - **严禁**在任何业务 CSS 中对 `.katex *` 覆写 `font-size` 或 `line-height`（会直接毁损 KaTeX 上下标与分式的相对 `em` 缩放比例）；
    - **严禁**对公式行容器（如 `.chalkboard-line`）同时设置 `overflow-x: auto; overflow-y: visible;`（CSS 规范会将 `overflow-y` 强算为 `auto` 导致每行冒出竖向滚动条），**严禁**对 A4 打印公式设置 `overflow-x: hidden` 造成静默裁切，窄窗网格列须用 `minmax(0, 1fr)` 与 `min-width: 0` 防横向撑爆。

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
| `npx tsx scripts/eval-multi-subject.ts` | 多学科真实端到端评测（支持 Dev/Holdout 分层、断点续跑与跨轮对比） |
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
