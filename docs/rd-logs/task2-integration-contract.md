# 衡准 EquiGrade · 任务 2：新一代学情诊断引擎生产集成接口契约清单

> **编制角色**：`data-auditor`（现状代码审计官）  
> **工作区绝对路径**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149`  
> **目的**：为 Round 2 胜出/融合学情诊断架构合入生产主干（`shared/`、`server/`、`src/`）提供零破坏、零越界、向后兼容且支持多学科平滑扩展的接口契约蓝图。

---

## 一、 绝对隔离红线（严禁触碰文件清单）

在任务 2 生产集成阶段，以下模块与文件**严禁修改**（仅允许通过既有只读接口调用）：

| 隔离边界 | 禁止修改路径（完整绝对路径） | 允许的交互方式 |
|---|---|---|
| **物理评分与建标引擎** | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\nextgenGrading\*`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\gradingEngine.ts` | 只读调用纯工具函数（如 `parseExactRadicalValue`、`runSymbolicPrecheckForSubquestion`），严禁改动任何判分逻辑与 Schema |
| **任务 6 存储底层** | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\historyStore.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\jsonFileCache.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\src\recordDetailCache.ts` | 仅通过 `historyStore.ts` 既有导出只读消费：`listTemplatesForAnalytics()`、`getTemplateForAnalytics(templateId)`、`resolveAssetPath()`、`resolveTemplateGradingText()`；如需读取单条 CoT 仅按需调既有 `getGradingRecordModelCalls(recordId)` |
| **数学混排渲染底层** | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\src\analytics\PedagogicalMathProse.tsx` | **只调用、严禁修改底层实现**；新 UI 统一复用 `<PedagogicalMathProse />`、`<ChalkboardFormula />`、`formatSubquestionHeading`、`formatStepBadge`、`humanizeAnalyticsSchemaLeaks` |
| **多学科底座定义** | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\shared\subjectPacks.ts` | 只读消费 `resolveRubricProfile()`、`getSubjectPack()`、`SUBJECT_PACKS`（见第 4 节） |
| **运行态数据与凭据** | `.data/`、`tmp/`、主仓 `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\*` | 绝对禁止入库或跨仓写操作 |

---

## 二、 跨端类型单点真源契约（`shared/learningAnalyticsTypes.ts`）

文件：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\shared\learningAnalyticsTypes.ts`（经 `shared/types.ts` 二次导出）。

### 2.1 必须保持 100% 向后兼容的既有接口与字段
以下既有类型被 `server/learningAnalytics.ts`、`server/reports/*`、`src/LearningAnalyticsPage.tsx`、`src/analytics/*` 及 90+ 既有单测直接消费，**严禁删除、重命名或收紧必填性**：
- 常量字典：`PHYSICS_COMPETENCY_KEYS`、`PHYSICS_COMPETENCY_LABELS`、`WRONG_ANSWER_CATEGORIES`、`WRONG_ANSWER_CATEGORY_LABELS`（老缓存与 `shared/analyticsProse.ts` 翻译表强依赖，保留不动；新学科能力维以增量字段扩展）。
- 核心 DTO：`CohortAnalyticsL1Report`、`SubquestionDiagnostic`、`ScorePointDiagnostic`、`WrongAnswerCluster`、`WrongProcessQuoteCluster`、`AnalyticsEvidenceSample`、`SolutionApproachCluster`、`CohortBatchSliceContext`、`CohortAnalyticsL2Briefing`（`schemaVersion: 2` 历史磁盘 JSON 必须继续可读！）、`CohortEvidenceEdition`、`CohortAnalyticsOverviewResponse`、`CohortAnalyticsPayload`。

### 2.2 推荐的增量扩展契约（Additive & Optional-Safe）
将胜出/融合架构的深度诊断能力以**可选增量字段**挂载至现有顶层契约（旧缓存 JSON 缺省时自动平滑降级，零数据迁移风险）：

1. **挂载到 `CohortAnalyticsL1Report`（确定性统计增强，零 LLM 成本实时可用）**：
   - `crossSubquestionDependencies?: CrossSubquestionDependencyEdge[]`：跨小问/跨步骤条件失分矩阵（`fromId`, `toId`, `pFailGivenFail`, `pFailGivenPass`, `phi`, `fisherPValue`, `inverseImmuneCount`, `sampleDenom`, `isZeroVariance`）。
   - `sameScoreDivergentClusters?: SameScoreDivergentGroup[]`：同分异因得分向量子群（`scoreValue`, `totalAtScore`, `subgroups[]` 含 `vectorSignature`, `count`, `recordIds`, `anonymousCodes`）。
   - `sampleQualitySignals?: { noiseRecordCount: number; needsReviewCount: number; pureBlankSheetCount: number; schemaMigratedSubqIds: string[]; reliabilityTier: "high" | "moderate" | "low" | "insufficient" }`：噪声、白卷、拆空迁移与样本可靠度信号。
   - `subjectId?: SubjectId; gradingParadigm?: GradingParadigm`：直接由 `resolveRubricProfile(template.rubric)` 注入。

2. **挂载到 `CohortAnalyticsL2Briefing` / `CohortAnalyticsPayload`（深度推理诊断包，支持 `schemaVersion: 2 | 3` 双版本读取）**：
   - 保持 `CohortAnalyticsL2Briefing` 原有全部字段继续生成与渲染（保证旧版 `HandoutExporters.ts`、`AnalyticsPrintReportPage.tsx`、`classMisconceptionDeck.ts` 零崩溃）；
   - 新增可选块 `deepDiagnosis?: DeepCohortDiagnosisV3`（对齐 `scripts/analytics-eval/contract.ts` 核心结构，经 `sanitizeAnalyticsProse` 全字段净词）：
     - `sampleScopeAssessment`（样本量、可靠度等级、外推边界政策、诚实留白声明）
     - `verifiedFindings[]`（每条强制绑定 `verdict: "confirmed" | "refined" | "insufficient_evidence"`、`scope`、`blindspotType`、`affectedRecordIds[]`、`denominatorCount`、`mechanismAnalysis`、`evidenceAnchors[]`（真实 `recordId`+`anonymousCode`+`subquestionId`+`quote`+`cropImageUrl`/`focusBoxNormalized`）、`counterexamplesOrLimits`）
     - `hiddenSubgroups[]`（同分异因/高分盲区/低分高杠杆分组 + 真实 `recordIds` + 分层策略）
     - `contrastPairs[]`（严格保证 `recordIdA !== recordIdB` 且对齐同一小问同一步骤分叉原式，无缝供 `SideBySideContrastBoard` 与 `classMisconceptionDeck` 消费）
     - `stratifiedInterventions[]`（基础保底组 / 关键突破组 / 拔尖清雷组 + 真变式验收门槛）
     - `abstentionsAndLimitations[]`（噪声/白卷/小样本/虚假相关诚实弃权清单）
     - `engineMeta?: { architectureId: string; stagesRun: string[]; falsifiedCount?: number }`（仅用于内部日志/版本菜单，严禁泄露到教师正文！）

---

## 三、 后端服务、缓存与 HTTP 路由契约

### 3.1 `server/index.ts` HTTP API 契约（必须 100% 保持路径与鉴权语义）
文件：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\index.ts`（L821–891）
- `GET /api/analytics/overview` → `listAnalyticsOverview()`
- `GET /api/templates/:id/analytics?briefingVersion=&batchIds=` → `getTemplateAnalyticsPayload(templateId, options)`
- `PATCH /api/templates/:id/analytics/batches` → `saveBatchCustomName()` + 返回刷新后 `CohortAnalyticsPayload`
- `POST /api/templates/:id/analytics/generate-l2` → `beginOperation("grading", ..., "cohort_learning_analytics")` → `generateCohortAnalyticsL2({ config, templateId, operationId })` → `failOperation` / `finally { releaseOperationModelCalls(operationId); }`（**红线：并发重入锁 `currentPostGradingRuns`、`AbortController` 取消检查 `throwIfOperationCancelled(operationId)` 与 `releaseOperationModelCalls` 清理不可破坏**）。
- 建议扩展（可选）：`POST /api/templates/:id/analytics/generate-l2` 可兼容可选 `batchIds` 请求体，或保持全年级生成并在 `getTemplateAnalyticsPayload` 分班切片时对 `verifiedFindings`/`hiddenSubgroups` 按切片 `recordIdSet` 做确定性子集投影与重算（解决原 `learningAnalytics.ts:2882` 分班切片直接丢弃 `evidenceEdition` 的痛点）。

### 3.2 `server/learningAnalytics.ts` 既有导出函数与必须修复的底层缺陷
文件：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\learningAnalytics.ts`
- **保留所有 24 个既有 `export`**（被 `server/learningAnalytics.test.ts`、`server/reports/*`、`server/index.ts` 直接导入，详见 `computeCohortAnalyticsL1`、`classifySubquestionLossCategory`、`buildWrongAnswerClusterKey`、`classifyFullScoreSolutionApproach`、`clusterRecordsIntoNaturalBatches`、`buildBatchSliceContext`、`sliceTemplateByBatchIds`、`readCachedL2Briefing`、`listAnalyticsOverview`、`getTemplateAnalyticsPayload`、`generateCohortAnalyticsL2`、`deduplicateL1VisualSamples`、`matchSubquestionIdForScriptStep` 等）。
- **必须顺手根治的既有 Bug**：
  1. `buildWrongAnswerClusterKey`（L483–487）：检测到逗号/分号分隔的多变量等式（如 `t=..., d=...`、`v_{B1}=..., v_{C1}=...`）时，必须逐段规范化并用 `|` 拼接，严禁仅取 `lastIndexOf("=")` 截断丢弃前序变量！同时保留单变量等式（如 `v_B = \sqrt{3\mu_0 g x_0}`）原有去左侧变量名行为以保证既有单测 100% 通过。
  2. `readCachedL2Briefing`（L2219–2232）：接受 `schemaVersion === 2 || schemaVersion === 3`（向后兼容 `.data/learning-analytics/*.json` 历史 7 个缓存文件，绝不因版本升级导致旧历史教案报空）。
  3. 确定性 D1 落盘守门（Ground-Truth Guard）：新引擎产出 `deepDiagnosis` 写入 `.data/learning-analytics/<templateId>.json` 前，**必须在后端代码层执行确定性核验**（所有 `affectedRecordIds` 真实存在于有效集、`recordIdA !== recordIdB`、分母严格匹配 `evaluatedSampleCount`、所有文本经 `sanitizeAnalyticsProse` 净化且 0 内部黑话）。
  4. **单点路由与提示词铁律**（遵循 `AGENTS.md` §2）：新增阶段提示词若属于正式路由，必须注册在 `shared/modelPrompts.ts` 并挂在既有 `cohort_learning_analytics` / `history_answer_annotation` / `history_annotation_synthesis` 等真实 `ModelRouteKey` 上，严禁留游离全局提示词；新模块拆分为独立子目录（如 `server/learningAnalytics/`）避免把 3,799 行的 `server/learningAnalytics.ts` 继续膨胀。

### 3.3 `server/learningAnalyticsProse.ts` & `shared/analyticsProse.ts` 净词契约
- 所有新增面向教师/家长的自然语言字段（含 `claim`、`mechanismAnalysis`、`counterexamplesOrLimits`、`classroomQuestion`、`stratifiedInterventions`、`abstentionsAndLimitations`）在后端落盘前**必须统一经过 `sanitizeAnalyticsProse()`**（短标签经 `sanitizeShortTagDisplay()`，黑板公式经 `normalizeBoardContrastLatex()`）。
- 扩充 `shared/analyticsProse.ts` 净词词典时，严禁破坏现有 5 条 `shared/analyticsProse.test.ts` 与 `server/learningAnalytics.test.ts` 断言；同时确保新增诊断术语枚举（如 `same_score_divergence`、`cross_subq_propagation`、`surface_execution`、`deep_cognitive`、`insufficient_evidence` 等）列入翻译/屏蔽表，杜绝任何英文枚举外泄（过 `teacher-ux-audit` 门禁 1）。

---

## 四、 多学科底座只读接入契约（`shared/subjectPacks.ts`）

文件：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\shared\subjectPacks.ts`（只读消费，无需改动其核心接口）。

| 接入环节 | 当前物理硬编码痛点 | 基于 `resolveRubricProfile(template.rubric)` 的多学科扩展方案 |
|---|---|---|
| 学科与题型识别 | `learningAnalytics.ts:3102` 写死 `"物理选择/实验/填空题"` / `"物理多问推导解答大题"` | 调用 `resolveRubricProfile(template.rubric)` 获取 `subjectPack.displayName`（物理/数学/化学/生物/语文/英语/历史/思想政治/地理）与 `gradingParadigm`（`atomic_blank`/`stepwise_derivation`/`point_matching`/`visual_diagram`/`rubric_band_essay`），动态注入诊断提示词与标题 |
| 公式与化学渲染策略 | 全盘默认物理 LaTeX 符号校验 | 读取 `subjectPack.rendererPolicy`（`enableMhchem`、`autoDetectInlineFormula`）：仅对 `autoDetectInlineFormula === true`（物理/数学/化学）启用符号/量纲物理自检；文科/生物（`false`）跳过物理量纲与公式强校验，改用要点踩点/史论逻辑/拼写规范诊断 |
| 错因分类与能力维 | 强制映射到 9 个 `PHYSICS_COMPETENCY_KEYS` | 物理默认继续映射 `PHYSICS_COMPETENCY_KEYS` 保持跨题雷达兼容；非物理学科通过 `deepDiagnosis` 的开放式中文 `domainSkillTag` + `gradingParadigm` 驱动归因，不强行套用物理能力维标签 |
| 选择题域与等价校验 | `isChoiceRubric` 写死 `A-F` | 读取 `subjectPack.verifierPolicy.defaultChoiceDomainPattern`（英语七选五支持 `A-G`）、`supportsIntervalAndSet`（数学/地理区间集合）、`caseSensitiveLiteral`（生物基因型/英语拼写） |
| 物理动图模板门控 | `CohortEvidenceReport.tsx:496` 无条件渲染 `PhysicsDiagramStage` | 仅当 `subject === "physics"` 时挂载 `PhysicsDiagramStage`；其他学科优雅隐藏物理仿真舞台 |

---

## 五、 商业交付报告集成契约（`server/reports/*`）

文件目录：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-learning-analytics-d58a9572c8911149\server\reports\`

1. **`server/reports/reportRoutes.ts`（HTTP 路由与 Query Schema 保持不变）**：
   - `GET /api/templates/:id/reports/student-diagnosis/records`
   - `GET /api/templates/:id/reports/student-diagnosis`（向 `generateStudentDiagnosisReport` 透传可选缓存的 `l2Briefing` 以解锁深度逐生处方）
   - `GET /api/templates/:id/reports/class-misconception-deck`（已读取 `readCachedL2Briefing(templateId)` 并透传给 `generateClassMisconceptionDeck`）
2. **`server/reports/studentDiagnosisReport.ts`（根治 12 条固定模板套话）**：
   - `StudentDiagnosisOptions` 新增可选 `l2Briefing?: CohortAnalyticsL2Briefing | null`（默认 `undefined`，保证现有 6 个 `studentDiagnosisReport.test.ts` 零破坏）。
   - 当 `l2Briefing?.deepDiagnosis` 存在且该生 `recordId` 命中某条 `verifiedFindings[].affectedRecordIds` 或 `hiddenSubgroups[].recordIds` 时，优先注入「基于该生卷面真实分叉机理的个体诊断 + 所属隐性分层定位 + 对应分层微练处方」，仅未命中时回退至既有 `buildAdviceForLossCategory()`；全字段仍经 `sanitizeReportProse()` 清洗。
3. **`server/reports/classMisconceptionDeck.ts`（零 PII 匿名课堂投屏包升级）**：
   - 当 `l2Briefing?.deepDiagnosis?.contrastPairs` 存在时，优先使用经过严格同问同步骤对齐、且 `recordIdA !== recordIdB` 的真实正反/同分异因对比对生成 `kind: "contrast"` 幻灯片，并附带 `counterexamplesOrLimits` 反例辨析提示；全量文本继续强制通过 `scrubPiiText(..., piiTokens)` 与 `safeAnonCode`（`样本 #NNN`）双重零 PII 护栏。
4. **`server/reports/reportCommon.ts`**：
   - 保持 `renderOfflineMathHtml`、`collectRecordEvidenceAnnotations`、`sanitizeStudentDisplayLabel`、`sanitizeReportProse` 导出稳定；同步将新引擎内部状态词加入 `MACHINE_JARGON_REPLACEMENTS` 防泄漏。

---

## 六、 前端工作台、离线导出与 Electron PDF 契约

### 6.1 `src/LearningAnalyticsPage.tsx` 与 `src/analytics/*`
- **铁律**：`src/analytics/PedagogicalMathProse.tsx` **严禁修改底层实现**，所有新组件直接复用 `<PedagogicalMathProse />` 与 `<ChalkboardFormula />`。
- **统一主视图体验（消除双分支割裂）**：
  - 保留左侧目录栏、顶部统计账本、`BatchSliceSelector`（平行班切换）、`SideBySideContrastBoard`（左错右优同屏对比）与 `CommercialReportExportModal` 入口。
  - 当 `payload.l2?.deepDiagnosis` 存在时，在连续讲义流中优雅呈现（遵循 `teacher-ux-audit` 门禁 4：克制用色、高主次视觉梯度、`tabular-nums`、零灰框碎片堆砌、`1180×720` 零横向溢出）：
    1. **学情定调与可靠度边界条**（小样本/噪声/拆空迁移时显式展示诚实边界提示，正常大样本保持极简）；
    2. **隐性分层与跨问链路洞察卡**（同分异因互补路径、高分段隐性盲区、低分段保底杠杆、跨问真传导 vs 免疫对照，点击任意证据样本直接唤起真实原卷/切片投屏，**修复原 `LearningAnalyticsPage.tsx:1920-1932` 造假 `score: 0` 样本对象问题**）；
    3. **升级 `buildSideBySideContrastCases()`（`src/analytics/SideBySideContrastBoard.tsx`）**：优先消费 `deepDiagnosis.contrastPairs` 中已对齐同问同步骤的双生对照（支持「错例 vs 满分」与「同分异因 A vs B」两种模式），无 `deepDiagnosis` 时原样回退至现有逻辑，确保既有 `newFeatures.edge.test.ts` 与 `LearningAnalyticsPage.test.ts` 全绿。
- **既有导出器向后兼容（`src/analytics/HandoutExporters.ts`）**：
  - `buildPrintableHtmlHandout({ l1, l2, mode })` 与 `buildMarkdownHandout(l1, l2)` 签名不变；当 `l2?.deepDiagnosis` 存在时，教师详案与 Markdown 增补「隐性分层与分层教学处方」「同分/正反对比要点」「证据边界说明」，学生无答案微练单仍 100% 剥离参考答案与解析。

### 6.2 `src/analytics/AnalyticsPrintReportPage.tsx` 与 `electron/analyticsPdfExport.ts`
- **A4 PDF 导出握手契约不可破坏**：`electron/analyticsPdfExport.ts:29-36` 强依赖打印页路由 `/analytics-print/:templateId/:mode?electron=1&pdf=1&briefingVersion=...` 写入 `document.documentElement.dataset.pdfReady = "true"` / `pdfError` / `pdfTitle`；新增深层诊断区块渲染至打印页时，必须确保所有新切片图片同样纳入 `collectVisibleEvidenceSamples()` 并等待 `waitForDomImageReady` 完成后再置位 `pdfReady="true"`。
- **多学科页眉自适应（`electron/analyticsPdfExport.ts:112-117`）**：后续若扩展非物理学科，页眉默认保持物理文案向后兼容，可按需由 `readyState.title` 驱动而无需改动 IPC 协议（`shared/electron.ts` 零破坏）。

---

## 七、 生产集成验收与活文档同步清单（提前锁定）

当 Round 2 胜出/融合架构进入正式落地阶段，必须按 `AGENTS.md` §2 & §5 过完以下门禁：
1. **编译与单测底线**：`npx tsc -b`、`npx tsc -p tsconfig.server.json`、`npx tsc -p tsconfig.electron.json`、`npx vitest run`（覆盖原有 915+ 测试 + 新增深度诊断/边界/失败路径/向后兼容单测）、`npm run build`。
2. **真实样本端到端实证**：在 Worktree `.data/` 真实主力批次（大题 `bba96338`/`43de5ef4` + 小题 `fa8f8055`/`6e4e5525` + 小样本 `e7fe3910`）上走通真实 API 调用、磁盘落盘与重启重读兼容旧 v2 缓存。
3. **前端实机巡检与教师盲审**：执行 `npm run ui:inspect -- start --session task2-analytics-audit`，亲自核验标准桌面视口与 `1180×720` 最小窗口的真实 PNG 截图，逐条通过 `.agents/skills/teacher-ux-audit/SKILL.md` 四道红线门禁，验毕 `stop` 释放后台会话。
4. **四份活文档同步更新**：同步更新 `AGENTS.md`、`docs/architecture-and-invariants.md`、`README.md`、`docs/background-ui-inspection.md`（若触及路由/巡检入口），并回填 `docs/rd-logs/task2-learning-analytics-ledger.md` 第 4–5 章。
