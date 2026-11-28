# 衡准 EquiGrade · 任务 3：全系统公式渲染专项修复持久化台账

- **任务编号与目标**：任务 3 — 全系统公式渲染专项修复（底层单真源渲染架构重塑 + 全界面统一接入 + 多学科/流式/打印/离线导出全覆盖）
- **工作树绝对路径**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3`
- **工作分支**：`feat/formula-rendering-overhaul`
- **台账维护者**：`auditor`（全链路与全界面盘点官）
- **最后更新时间**：2026-11-28（全 4 轮实机视觉验收 100% 零缺陷通过、全仓 948 项测试与三端构建全绿、活文档同步完成）

## 0. 强制铁律与边界声明

1. **实机视觉验收硬门槛**：严禁以静态源码审查、构建成功或单测通过替代实机验收；必须通过真实应用运行 + Electron/浏览器自动化（`ui:inspect`）+ 真实 PNG 截图人工视觉审查完成多轮闭环。
2. **后端核心零触碰红线**：
   - 严禁修改 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\nextgenGrading\*`
   - 严禁修改 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\gradingEngine.ts`
   - 严禁修改 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\learningAnalytics.ts`
   - 严禁修改主仓真实数据目录 `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\.data`
3. **活文档现状核验**：工作树中已存在 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\docs\architecture-and-invariants.md` 与 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\docs\background-ui-inspection.md`；经实证检查，工作树根目录不存在 `AGENTS.md`。

---

## 一、全系统公式数据流与传输链路总览

全系统公式（LaTeX / OMML / MathType / Unicode 数学与理化符号 / Markdown 混排）流经 **6 条核心链路**：

| 链路编号 | 链路名称 | 关键源码路径（绝对路径） | 核心风险与现状缺陷 |
| --- | --- | --- | --- |
| **L1** | Word / OMML / MathType 导入解析链路 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\wordMath.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\mathtypeMtef.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\documentExtractor.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\examPaperImporter.ts` | `documentExtractor.ts` L398/L533 用单 `$` 包裹 OMML 转换结果，若 `eqArr`/矩阵含 `\n` 会导致 `splitFormulaTextBlocks` 找不到闭合 `$` 并短路后续公式；`wordMath.ts` 缺化学/集合符号且遇未知结构抛硬错；`mathtypeMtef.ts` L445/L685 输出 KaTeX 不支持的 `\utilde`/`\overbracket`。 |
| **L2** | LLM 结构化输出 JSON 转义与公式合法性校验链路 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\formulaProtocol.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\formulaValidation.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\modelClient.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\learningAnalyticsProse.ts` | `server\formulaValidation.ts` L1 与 `server\learningAnalyticsProse.ts` L1 **均未导入 `katex/contrib/mhchem`**，后端直接拒收合法 `\ce{...}`/`\pu{...}`；`formulaProtocol.ts` 与 `src/math.ts` 存在双份漂移的 JSON 控制字符修复表，遗漏 `\flat`/`\ni`/`\notin`/`\newline`/`\Big*`/`\text*` 及非字母转义（`\{` `\|` `\%` `\_` 等）。 |
| **L3** | 历史记录持久化与重新加载链路 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\historyStore.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx`（`HistoryPage` / `RecordPage`）<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\App.tsx`（`ResultDetail`） | 历史记录 JSON 按原样存盘并在重载时经由 `HistoryPage`、`RecordPage`、`ResultDetail`、`HumanReviewPanel` 还原；若历史数据中含有未修复的控制字符（如 `\f` 吞掉 `\frac`）、裸 LaTeX 或多行 OMML，前端二次渲染无统一修复/容错机制，且历史列表页多处摘要与芯片直接裸文本展示或粗暴 `.slice()` 截断。 |
| **L4** | 流式生成（SSE / chunk）与模型推理观测链路 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\responsesAgentClient.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\agyAcpClient.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\LogsObservatory.tsx`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\logPresentation.tsx`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\AmbientMonitorView.tsx` | 全系统**完全缺失流式边界态（`streaming` / `math-pending`）**：chunk 传输中途若末尾处于未闭合 `$x+` / `\frac{a` / `\begin{aligned}`，当前 `splitFormulaTextBlocks` 直接短路或报错；同时 `LogsObservatory.tsx` L1058 与 `logPresentation.tsx` L447 的 `reasoningContent` 直接用 `<pre>` 裸显示含 Markdown 与 LaTeX 的推理链。 |
| **L5** | 前端页面与交互组件渲染链路（5 套割裂管线） | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\math.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\Formula.tsx`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\PedagogicalMathProse.tsx`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\analyticsProse.ts` | `Formula`/`MathText`、`PedagogicalMathProse`/`ChalkboardFormula`、`renderClusterExpression`（2 份重复）、`renderHeadlineExpression` 各自维护分词与裸公式启发式；无 Markdown + LaTeX 冲突保护 AST；全域漏传 `subject` 策略；大量业务字段裸文本渲染或滥用 `formulaByDefault`。 |
| **L6** | A4 打印讲义与商业离线报告（HTML / Markdown）导出链路 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\AnalyticsPrintReportPage.tsx`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\HandoutExporters.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\reportCommon.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\studentDiagnosisReport.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\classMisconceptionDeck.ts` | `reportCommon.ts` L4 与 `HandoutExporters.ts` L1 未导入 `mhchem`；两者均传 `throwOnError: false`，非法表达式会直接把红色 `.katex-error` HTML 注入交付报告；`reportCommon.ts` L332-379 甚至未调用 `normalizeLatex`；`analyticsPrint.css` L398 对打印块级公式设 `overflow-x: hidden` 导致静默裁切，L1262-1273 用 `.katex *` 覆写字体破坏上下标比例。 |

---

## 二、全界面与全模块公式触点地毯式盘点矩阵

> 说明：下表覆盖全部 10 大业务场景，每一项均经由源码逐行只读实证。`责任人` 列对应协调器 `#10` 确认的分工边界（`engine-architect` 负责底层协议/引擎/统一 CSS/导出引擎，`ui-integrator` 负责上层业务 `.tsx` 与业务页面 CSS）。

### A. 试题管理（含 Word / OMML / MathType 导入预览、编辑与模板列表）

| 绝对文件路径 | 行号 | 触点 / 字段 | 当前渲染方式 | 已实证缺陷 | 责任人 |
| --- | --- | --- | --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\wordMath.ts` | L1-134 | Word OMML `<m:oMath>` 转 LaTeX | 字符串拼接转换 | 缺失 `⇌`/`⇄`/`↑`/`↓`/`℃`/集合符号映射；遇不支持 accent/delimiter 直接抛硬错导致公式丢失 | `engine-architect` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\mathtypeMtef.ts` | L445, L685, L1-948 | MathType MTEF 二进制转 LaTeX | 递归节点转 LaTeX | L445 输出 `\utilde`、L685 输出 `\overbracket`，均为 KaTeX 非内置命令，渲染直接报错 | `engine-architect` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\documentExtractor.ts` | L398, L533 | OMML / MTEF 内嵌回写文本 | 固定包裹 `$${latex}$` | 若多行公式（`eqArr`/矩阵）含 `\n` 被单 `$` 包裹，前端行内扫描遇 `\n` 中断并引发后续公式全部失效 | `engine-architect`（协议容错） |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx` | L2083 | `TemplateTable` 试题标题 `item.title` | 裸文本 `{item.title}` | 标题含物理量/化学式/公式（如 `$v_0$`、`\ce{H2SO4}`）时直接露源码 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx` | L2897, L2930, L3038, L3214, L3231 | `ExamPaperBatchImportPanel` 整卷导入题目 `title`、`warnings` | 裸文本 | 整卷导入预览中的题目标题及解析告警含公式时裸露源码 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx` | L3062, L3083 | `ExamPaperBatchImportPanel` 小问题干/标准答案预览 | `<MathText>`（未传 `subject`，策略与创建页不一致） | 漏传学科策略 `subject`，与 `TemplateCreatePage` 渲染行为割裂 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx` | L3685, L3783, L3791, L3808, L3809 | `TemplateCreatePage` 导入告警与题干/答案预览 | L3685/L3808 裸文本；L3783/L3791/L3809 `<MathText formulaByDefault />` | 告警裸渲染；长中文题干与参考答案散文滥用 `formulaByDefault` 触发误判；漏传 `subject` | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx` | L4229-4244 | `TemplateDetailPage` 题干与参考答案编辑 `textarea` | 纯 `<textarea>`，无实时预览 | 编辑页缺少 `<MaterialFormulaPreview>` 实时公式预览，教师改题无法即时验错 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx` | L4281, L4292, L4306 | `TemplateDetailPage` 题干、答案、评分点详情 | `<MathText formulaByDefault />` | 长中文散文滥用 `formulaByDefault`，且未透传 `rubric.subject` | `ui-integrator` |

### B. 评分标准（Rubric 得分点 / 细则 / 备注 / 期望答案）

| 绝对文件路径 | 行号 | 触点 / 字段 | 当前渲染方式 | 已实证缺陷 | 责任人 |
| --- | --- | --- | --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx` | L1341, L1387, L1412 | `TemplateInspector` 模板标题、题干、得分点描述 | L1341 裸文本；L1387/L1412 `<MathText formulaByDefault />` | 标题漏渲染；散文题干与评分细则误用 `formulaByDefault`；漏传 `subject` | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\App.tsx` | L1079, L1081, L1082, L1083 | Rubric 预览卡片：`warnings`、`rubric.title`、题干、`subquestion.title`、`point.title`、`point.description` | L1079/L1081/L1083 裸文本；L1082 `formulaByDefault` | 几乎所有评分标准子标题、得分点名称与描述均裸露 LaTeX；题干滥用 `formulaByDefault` | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\ScorePointGuidance.tsx` | 全文件 | 得分点提示与细则组件 | `<MathText>`（无 `subject`） | 缺失 `subject` 透传，不支持 Markdown 混排与统一容错策略 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\ScorePointMasteryTable.tsx` | L1-80 | 评分点掌握度表格 | `<MathText>` / 文本混用 | 表格单元格内长公式缺统一溢出/换行防护，需对齐新 `RichFormulaText`/`MathText` | `ui-integrator` |

### C. 学生作答（OCR / 盲读 / 结构槽 / 涂改对照 / 卷面转录）

| 绝对文件路径 | 行号 | 触点 / 字段 | 当前渲染方式 | 已实证缺陷 | 责任人 |
| --- | --- | --- | --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\App.tsx` | L1409, L1461, L1468 | `NextGenEvidencePanel`：`subLabel`、`ignoredAlterations`、`ev.forensicNote` | L1409/L1468 裸文本；L1461 `<MathText>`（未传 `formulaByDefault`） | `forensicNote`（涂改取证说明）常含学生表达式却裸渲染；`ignoredAlterations` 与 `effectiveAnswer` 模式不一致 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\App.tsx` | L1635 | `transcript-original` 卷面原始转录 `line.text` | 裸文本 `{line.text}` | OCR/盲读转录文本含 LaTeX 或数学符号时原样暴露源码 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\HumanReviewPanel.tsx` | L1074, L1082, L1337, L1348 | `effectiveAnswer`、`ignoredAlterations`、切片 `semanticLabel`、底部识别作答区 | L1337 裸文本；L1082 漏传公式模式；L1348 调旧 `prettifyInlinePhysicsLabel` | `ignoredAlterations` 漏公式模式；`semanticLabel` 小问标题含符号裸露；底部 `.optical-evidence-answers` 受 `desktop.css` L2068 `.katex * { font-size: 1em; }` 破坏上下标比例 | `ui-integrator` |

### D. 批改结果（得分原因 / 扣分依据 / 高风险预警 / 复核仲裁）

| 绝对文件路径 | 行号 | 触点 / 字段 | 当前渲染方式 | 已实证缺陷 | 责任人 |
| --- | --- | --- | --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\App.tsx` | L1304, L1329 | `GradingReliabilityPanel` 摘要与注意事项 `item.text` | L1304 `formulaByDefault`；L1329 裸文本 | L1329 注意事项裸渲染；L1304 长中文说明滥用 `formulaByDefault` | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\App.tsx` | L1536, L1570, L1580, L1595, L1596, L1604, L1605, L1615 | 高风险预警清单（`subquestionTitle`/`studentAnswer`/`referenceAnswer`/`reason`）及小问得分点明细（`scorePoint.title`/理由） | L1536/L1580/L1595/L1604 裸文本；L1570/L1596/L1605/L1615 `formulaByDefault` | 高风险学生作答、标准答案与扣分原因全裸露 LaTeX；得分理由散文滥用 `formulaByDefault` | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\App.tsx` | L1714, L1717, L1718 | `ResponsesAgentAuditPanel`：`finalBasis`、`independentVerifier.summary`、`conflict.reason`、`reviewReasons` | 全部裸文本 | 仲裁依据与独立校验冲突原因含表达式时全裸露 LaTeX | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\HumanReviewPanel.tsx` | L932, L943, L1094, L1113 | `cleanedReviewReasons`、`review.reviewNote`、AI 判分说明与扣分原因 | L932/L943 裸文本；L1094/L1113 `formulaByDefault` | 复核原因与教师批注裸渲染；长中文判分理由滥用 `formulaByDefault`；漏传 `subject` | `ui-integrator` |

### E. AI 教师 / 批改讲解 / 推理过程与日志观测台

| 绝对文件路径 | 行号 | 触点 / 字段 | 当前渲染方式 | 已实证缺陷 | 责任人 |
| --- | --- | --- | --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\LogsObservatory.tsx` | L701, L802-806, L892, L1058 | `friendlySummary`、`cleanMessage`、Inspector 标题、AI `reasoningContent` 推理链 | 全部裸文本 / `<pre>` | AI 思考过程（CoT）常含 Markdown 列表、加粗与大量 LaTeX，当前 `<pre>` 裸露全量源码且无流式平滑渲染 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\logPresentation.tsx` | L253, L286, L399, L447, L496 | `LogDetailsSummary` chip、`ResultValue`、`ModelResultSummary` 标量降级、`reasoningContent`、`call.message` | L253/L286 全量 `formulaByDefault`；L399/L447/L496 裸文本/`<pre>` | `model`/`routeKey`/`durationMs` 等含 `_` 元数据被 `formulaByDefault` 误渲染为斜体下标；`reasoningContent` 与 `call.message` 裸露源码 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\AmbientMonitorView.tsx` | 全文件（618 行） | 实时批改看板/监控摘要 | 裸文本 / 局部摘要 | 实时作业标题与状态说明无公式感知渲染 | `ui-integrator` |

### F. 学情诊断 / 统计分析 / 图表标签 / 物理交互动画 / 共性错因

| 绝对文件路径 | 行号 | 触点 / 字段 | 当前渲染方式 | 已实证缺陷 | 责任人 |
| --- | --- | --- | --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\LearningAnalyticsPage.tsx` | L124, L245-253, L267-272 | `wp.pointTitle.slice(0,5)`、`buildCompactPillTag` (`clean.slice(0,7)`)、`renderClusterExpression` | 非公式安全盲截断 + ad-hoc 切换函数 | 截断可能从 `$...$` 中腰切开制造未闭合公式；`renderClusterExpression` 与打印页重复 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\LearningAnalyticsPage.tsx` | L330, L335, L351, L363, L573-577, L744, L1418, L1468, L1783 | `ClusterTraceList`（`matchedSteps`/`fs.pointTitle`/`omittedSteps`）、`shortErrorTag`、`approach.label`、题目标题 `templateTitle` | 全部裸文本 | 共性错因标签、步骤跟踪与题目标题含表达式时直接裸露 LaTeX | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\LearningAnalyticsPage.tsx` | L2171 | 多答案 `" / "` 拼接后送入公式渲染 | `answers.join(" / ")` -> `MathText` | `normalizeLatex` 裸斜杠转分数将 `A / B` 误转为 `\frac{A}{B}` | `engine-architect` + `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\CohortEvidenceReport.tsx` | L217, L307, L410, L543 | `example.label`、`cohortBaselineNote`、`sq.title`、`badge.text` | 全部裸文本 | 学情证据报告小问标题、基线说明与典型样例标签含公式时裸露 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\SideBySideContrastBoard.tsx` | L66-73, L288, L403, L510, L533 | `firstSentence` 盲截、`title` 原生 Tooltip、`shortErrorTag`、`approachTag`、`" / "` 拼接 | 盲截 + 裸文本 + 裸 Tooltip | `firstSentence` 破坏 `$...$`；原生 `title` 悬浮露出 `$...$`；错因/解法标签裸渲染；多解 `" / "` 被误转分式 | `ui-integrator` + `engine-architect` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\BatchSliceSelector.tsx` | L317 | 班级/批次薄弱项 `batch.topWeaknessNote` | 裸文本 | 批次共性薄弱点含公式或符号时裸露源码 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\physicsDiagrams\PhysicsDiagramStage.tsx` | L302, L308 | `phase.formula`、`phase.note` | 裸文本（手写 Unicode 如 `Q → ½mv₀²`、`FN − mg cosθ = mv²/R`） | 物理阶段公式与注释未接入 KaTeX 渲染，排版不规范且无法复用统一符号规范 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\SwingBeltFlightAnimation.tsx` | L310, L312, L424, L482, L502, L647, L652, L665, L687, L773-786 | 实时物理量遥测卡片 `W_电`、`ΔE_k`、`E_k`、`v_C`、`v_x`、`v_y` 及 Canvas 标签 | DOM 裸文本 ASCII 下标 + Canvas `fillText` | 遥测卡片直接裸露 `W_电`、`ΔE_k`、`v_C`、`v_x`、`v_y` ASCII 下标 | `ui-integrator` |

### G. 商业交付报告、A4 打印讲义（`/analytics-print/...`）与离线导出预览

| 绝对文件路径 | 行号 | 触点 / 字段 | 当前渲染方式 | 已实证缺陷 | 责任人 |
| --- | --- | --- | --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\AnalyticsPrintReportPage.tsx` | L202-207, L689-693, L845, L926, L1185, L1550 | `renderClusterExpression`、`review.shortErrorTag`、`l1.templateTitle`、多答案 `" / "` 拼接 | 重复分支 + 裸文本 + 裸拼接 | 与主页面逻辑重复；错因短签与题目标题裸渲染；`" / "` 误变分式 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\HandoutExporters.ts` | L1, L59-89, L133, L153, L164, L178 | 离线 HTML / Markdown 讲义导出器 | `katex.renderToString(..., { output: "mathml", throwOnError: false })`；标题/标签裸拼接 | **未导 `mhchem`**（化学 `\ce`/`\pu` 崩红）；`throwOnError: false` 注入红字报错；`templateTitle`/`competencyLabel`/`shortErrorTag` 漏渲染 | `engine-architect` + `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\CommercialReportExportModal.tsx` | L1-374 | 商业报告导出配置与预览弹窗 | 弹窗摘要文本 | 需同步校验预览字段与导出结果公式一致性 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\reportCommon.ts` | L4, L332-379 | 离线商业 HTML 报告公共公式渲染器 `renderOfflineMathHtml` | `katex.renderToString(..., { throwOnError: false })` | **未导 `mhchem`**；跳过 `normalizeLatex`；`throwOnError: false` 直接输出红色 `.katex-error` 到交付文档 | `engine-architect` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\studentDiagnosisReport.ts` | L558 | 学生诊断报告标题 `examTitle` | 裸 HTML 转义文本 | 标题含公式符号时未走公式渲染 | `ui-integrator` / 报告模板审校 |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\classMisconceptionDeck.ts` | L694, L744 | 班级共性错因讲义 `approachTag`、`deckTitle` | 裸 HTML 转义文本 | 解法标签与讲义标题含公式符号时未走公式渲染 | `ui-integrator` / 报告模板审校 |

### H. 弹窗 / 抽屉 / Tooltip / 折叠面板

| 绝对文件路径 | 行号 | 触点 / 字段 | 当前渲染方式 | 已实证缺陷 | 责任人 |
| --- | --- | --- | --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx` | L351, L1589 | `StartGradingConfirmModal` `rubricTitle`、`ActiveJobPage` 标题 | 裸文本 | 弹窗与任务头若题目名含公式则裸露源码 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\ProjectorModals.tsx` | L278, L316, L332-337, L391, L505, L557, L639 | 投屏大屏模态框：`badgeText`、`renderHeadlineExpression`、`templateTitle`、`current.subtitle`、`item.pillLabel` | 第 3 份重复 ad-hoc 切换 + 多处裸文本 | 投屏演示徽章、副标题、胶囊标签与题目标题均裸渲染 | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx` / `src\analytics\SideBySideContrastBoard.tsx` | L5457 / L288 | 原生 HTML `title={...}` Tooltip（高风险原因、错因摘要） | 原生 `title` 传含 `$...$` / `\frac` 原始串 | 鼠标悬停展示生硬 LaTeX 源码，缺乏可读纯文本清洗 | `ui-integrator` |

### I. 流式生成（SSE / chunk）链路

| 绝对文件路径 | 行号 | 触点 / 字段 | 当前渲染方式 | 已实证缺陷 | 责任人 |
| --- | --- | --- | --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\formulaProtocol.ts` | L18-73 | `splitFormulaTextBlocks` | 无 `streaming` 选项；遇未闭合定界符直接 `break` | 流式半截 chunk（如 `$v_0 = \frac{1`、`$$\begin{aligned} a=1`）导致整段渲染闪烁、报错或前序/后续公式崩溃 | `engine-architect` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\Formula.tsx` / `src\LogsObservatory.tsx` | 全文件 / L1058 | 流式对话、AI 实时输出与推理链展示 | 无 `streaming` prop；推理链 `<pre>` 裸输出 | 无法对已闭合前序公式稳定渲染并对末尾未闭合片段提供无红框柔和过渡 | `engine-architect` + `ui-integrator` |

### J. 历史记录保存与重新加载链路

| 绝对文件路径 | 行号 | 触点 / 字段 | 当前渲染方式 | 已实证缺陷 | 责任人 |
| --- | --- | --- | --- | --- | --- |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\DesktopApp.tsx` | L5062, L5409, L5416, L5458, L5461, L5733 | `HistoryPage` 模板名、小问 `history-subq-mini-chip`、`highRisk.shortSummary`、`humanizeTeacherPendingReason`、`RecordPage` 标题 | 裸文本 + 盲截 `shortTitle.length > 6` | 历史记录重加载后，小问短签 `<=6` 直接裸露 `$v_0$`，超长则从公式中间切断；高风险摘要与待复核原因裸露 LaTeX | `ui-integrator` |
| `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\historyStore.ts` | 全文件 | 批改记录磁盘 JSON 序列化与读取 | `JSON.stringify` / `JSON.parse` 透传 | 历史脏数据（旧版未修复的 `\f`/`\t` 受损 LaTeX 或裸公式）重载时完全依赖前端容错恢复 | `engine-architect`（协议与前端自愈） |

---

## 三、根因深度剖析与分类清单（R1–R9）

### R1. Markdown 与 LaTeX 冲突（系统级缺失安全 AST）
- **实证位置**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\Formula.tsx`、`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\PedagogicalMathProse.tsx`、`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\LogsObservatory.tsx`
- **根因机理**：全系统尚无「先隔离代码块与公式 Token、再解析 Markdown」的统一 AST 管线。导致：
  - 公式中的 `_`、`*` 易与 Markdown 斜体/加粗冲突（如 `$a_1 + b_2$`、`$x*y*z$`）；
  - 表格单元格内绝对值/范数 `$|x|$`、`$\\|v\\|$` 会被朴素表格分割器劈裂列结构；
  - 比较运算符 `$x < y > z$` 若经 HTML 拼接易被当作未闭合标签吞噬；
  - 行内代码 `` `$a+b$` `` 与围栏代码块 ```` ```...``` ```` 内的 `$` 未受保护而被强行编译为数学公式。

### R2. 分隔符解析短路与未闭合流式边界崩塌
- **实证位置**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\formulaProtocol.ts` L18-L73、`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\analyticsProse.ts` L460-L571
- **根因机理**：
  - `splitFormulaTextBlocks`（L54-L58）在遇到**第一个**未闭合 `$` / `$$` / `\(` / `\[` 时直接执行 `break`，导致该点之后整段乃至整篇所有合法公式全部沦为原始文本；
  - `findClosingDelimiter`（L20）对行内 `$` 遇换行即停，与 `documentExtractor.ts` L398/L533 用单 `$` 包裹多行 OMML 产生连锁灾难；
  - `analyticsProse.ts` L460-L571 `truncateMathSafeProse` 仅追踪 `$`/`$$`，忽略 `\(...\)` 与 `\[...\]`；
  - 无 `streaming: true` 末尾未闭合态（`math-pending`）支持。

### R3. JSON 转义与控制字符吞噬（双份漂移正则 + 换行误折叠）
- **实证位置**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\formulaProtocol.ts` L91-L187、`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\math.ts` L146-L157
- **根因机理**：
  - LLM 输出 JSON 时若少写反斜杠，`\frac`/`\beta`/`\nabla`/`\rho`/`\theta` 等会被 `JSON.parse` 吞成 `\f` `\b` `\n` `\r` `\t` 控制字符；
  - `formulaProtocol.ts` 与 `src/math.ts` 分别维护了两份不一致的修复词典，均漏掉 `\flat`、`\ni`、`\nless`、`\ngtr`、`\notin`、`\newline`、`\Big*`、`\bigg*`、`\text*` 以及非字母转义（`\{` `\}` `\[` `\]` `\(` `\)` `\|` `\%` `\$` `\_`）；
  - `src/math.ts` L156 的 `.replace(/(^|[^\\])\\{2}(?=[A-Za-z])/g, "$1\\")` 会**误毁** `aligned`/`cases`/`matrix` 内紧接字母变量的 LaTeX 换行符 `\\`（如 `a=1\\b=2` 坍塌为 `a=1\b=2`）。

### R4. 货币 `$`、`snake_case`、日期、复合单位与英文短语误判
- **实证位置**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\math.ts` L28-L72、L281-L305、L434-L450
- **根因机理**：
  - 扫描器无货币防护：`$10`、`$5.50 ~ $12.80`、`价格 $100 至 $200` 中间段会被错误配对为行内数学；
  - `isLikelyFormula`（L42）只要命中 `_` 就返回 `true`，将 `snake_case_id`、`route_key`、`gpt_4o` 等程序标识符误判为公式；
  - `normalizeLatex`（L281-L305）裸斜杠转 `\frac` 误伤日期（`2026/11/28`）、URL、连除及复合理化单位（`unitToken` 漏掉 `g`/`kg`/`C`/`F`/`T`/`eV`/`rad`/`℃`，导致 `g/cm^3`、`kg\cdot m/s` 损坏）；并且当 UI 用 `" / "` 拼接多个答案（`LearningAnalyticsPage.tsx:2171`、`AnalyticsPrintReportPage.tsx:1185`、`SideBySideContrastBoard.tsx:533`）时会被误变成分数；
  - `prettifyInlinePhysicsLabel`（L434）一旦文本里已含任意 `$` 或 `\(` 就整体提前返回，导致后半句裸露的 `v_0`、`theta` 完全失灵。

### R5. 化学 `\ce{...}` / `\pu{...}` 与 `mhchem` 多处缺失
- **实证位置**：
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\formulaValidation.ts` L1
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\learningAnalyticsProse.ts` L1
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\reportCommon.ts` L4
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\HandoutExporters.ts` L1
  - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\math.ts` L159-L167
- **根因机理**：后端校验、学情文案校验、商业 HTML 报告导出、前端离线讲义导出 **4 处调用 KaTeX 均未加载 `katex/contrib/mhchem`**；`src/math.ts` 对 `\ce` 的预处理未覆盖 `↑`/`\uparrow`、`↓`/`\downarrow` 及嵌套反应条件 `->[\ce{MnO2}][\Delta]`。

### R6. KaTeX 错误降级策略失控（丑陋「原文」框与红字污染导出）
- **实证位置**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\Formula.tsx` L110、`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\HandoutExporters.ts` L71、`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\reportCommon.ts` L350/L367
- **根因机理**：
  - 缺少「规范化编译 -> 自动修复重试（括号平衡/不兼容宏替换/裸 `&`&`\\` 包装） -> 温和无红字可读数学文本」三级容错；
  - `Formula.tsx` 失败直接弹出突兀的 `原文` 错误盒；离线导出使用 `throwOnError: false` 把刺眼的红色 `.katex-error` DOM 直接写进交付给教师/学校的商业 HTML 报告。

### R7. Word / OMML / MathType MTEF 转换与 KaTeX 兼容断层
- **实证位置**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\wordMath.ts`、`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\mathtypeMtef.ts` L445 & L685、`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\documentExtractor.ts` L398 & L533
- **根因机理**：OMML 与 MTEF 转换器未与 KaTeX 支持集对齐，遗漏常见理化符号且输出非标准命令 `\utilde`/`\overbracket`。

### R8. CSS 排版破坏、`.katex *` 比例毁损与容器/打印截断
- **实证位置**：
  1. **3 处 `.katex *` 强覆写破坏上下标与分式层级比例**：
     - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\desktop.css` L2068-L2074（`.optical-evidence-answers ... .katex * { font-size: 1em; }`）
     - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\desktop.css` L3346-L3354（`.chalkboard-math .katex * { font-size: 13px; line-height: 1.7; }`）
     - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\analyticsPrint.css` L1262-L1273（`.a4-print-chalkboard-body .katex * { font-size: 11.2px; line-height: 1.65; }`）
  2. **打印态横向静默截断**：
     - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\analyticsPrint.css` L393-L399（`.a4-report-sheet .formula-rendered.display { overflow-x: hidden; }`）
  3. **行内基线偏移、垂直裁剪与窄屏 `1180×720` 撑爆**：
     - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\styles.css` L283-L289（行内 `inline-block; vertical-align: middle; font-size: 13px;` 破坏中文基线；块级 `overflow-y: hidden` 裁切积分/高分式）；L299（`.rubric-table-row`）与 L408（`.decision-row`）使用 `1fr` 而非 `minmax(0, 1fr)`；
     - `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\desktop.css` L430、L2051-L2066、L3637、L4062、L4111-L4120、L4974-L4979、L5173-L5178、L8603-L8617：多处紧凑公式盒设 `overflow-y: hidden` 配极小垂直内边距或 `white-space: nowrap; overflow: hidden`，切掉高分式与上下标。

### R9. 业务 UI 层系统性误用（`formulaByDefault` 滥用、漏传 `subject`、割裂分支与盲截断）
- **核心问题**：
  1. `DesktopApp.tsx`、`App.tsx`、`HumanReviewPanel.tsx`、`logPresentation.tsx` 多达 18+ 处对中文长散文、日志元数据芯片误传 `formulaByDefault`；
  2. 全系统业务页面（除 `PedagogicalMathProse` 少数调用外）均未将 `rubric.subject` 透传到渲染组件，使 `shared/subjectPacks.ts` 学科渲染策略形同虚设；
  3. `renderClusterExpression` / `renderHeadlineExpression` 存在 3 份重复 ad-hoc 开关；
  4. `SideBySideContrastBoard.tsx` L66-73、`LearningAnalyticsPage.tsx` L124/L252、`DesktopApp.tsx` L5409 直接用 `.slice()` 截断可能包含公式的字符串。

---

## 四、底层四层架构重构契约与分工落地台账（`#8` / `#10` / `#12` / `#17` / `#19`）

| 模块层 | 目标文件绝对路径 | 责任人 | 状态与落地实证 |
| --- | --- | --- | --- |
| 第 1 层 · 协议与词法层 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\formulaProtocol.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\analyticsProse.ts` | `engine-architect` | **已完成（`#17`）**：统一 JSON 控制字符与非字母转义修复词典；重构 `tokenizeFormulaText`/`splitFormulaTextBlocks`（代码隔离、货币防护、消除未闭合 `$` 短路、新增 `streaming` 末尾 `math-pending` 态）；扩展 `unescapeAnalyticsLineBreaks` 解决字面 `\n` 断式；升级 `truncateMathSafeProse` 全定界符追踪 |
| 第 2 层 · 归一化与三级容错编译层 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\formulaNormalizer.ts`（新建）<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\math.ts` | `engine-architect` | **已完成（`#17`）**：单真源先修复控制符再 `.trim()`、全域 `mhchem`、Unicode 归一化、递归嵌套根号、保护 `aligned*`/`f^*(x)`/`\operatorname*`、紧邻变量换行 `\\c` 规范化、严格 `isLikelyFormula`、三级容错零红字降级、`src\math.ts` 薄门面 + 1024 条 LRU 缓存 |
| 第 3 层 · Markdown + LaTeX 安全 AST 与组件层 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\richFormulaAst.ts`（新建）<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\Formula.tsx`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\PedagogicalMathProse.tsx` | `engine-architect` | **已完成（`#17`）**：原子掩码保护公式/代码再解析 Markdown + 公式感知 GFM 表格（免疫 `_`/`*`/`\\`/`|`/`<>` 与 XSS）；新增 `RichFormulaText`；`PedagogicalMathProse` 与 `ChalkboardFormula` 彻底合流（`splitChalkboardLines` 保护 `cases`/`matrix`/`array`） |
| 第 4 层 · 统一公式样式与字体预热层 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\formula.css`（新建）<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\main.tsx` | `engine-architect` | **已完成（`#17`）**：统一基线/横滚/零红框降级/流式柔态/窄窗与 `@media print` 样式；`src\main.tsx` 末尾导入并预热 `KaTeX_Main`/`KaTeX_Math`/`KaTeX_Size1`/`KaTeX_Size2` 消除首屏 FOIT |
| 后端协议、Word/MTEF 与离线报告修复 | `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\formulaValidation.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\learningAnalyticsProse.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\documentExtractor.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\reportCommon.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\studentDiagnosisReport.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\reports\classMisconceptionDeck.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\src\analytics\HandoutExporters.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\wordMath.ts`<br>`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\server\mathtypeMtef.ts` | `engine-architect` | **已完成（`#17`）**：后端校验与离线报告全量补齐 `mhchem` 与零红字降级；补齐 `examTitle`/`approachTag`/`deckTitle`；OMML 多行自动 `$$...$$`；替换 MTEF 非内置 `\utilde`/`\overbracket`；`npm run build` & `npm run build:server` 均 Exit Code 0（零触碰判分核心与学情算法） |
| 上层业务 UI 全量统一接入与页面 CSS 修复 | 15 个业务 `.tsx`：`src\ScorePointGuidance.tsx`、`src\HumanReviewPanel.tsx`、`src\App.tsx`、`src\DesktopApp.tsx`、`src\LearningAnalyticsPage.tsx`、`src\analytics\AnalyticsPrintReportPage.tsx`、`src\analytics\CohortEvidenceReport.tsx`、`src\analytics\SideBySideContrastBoard.tsx`、`src\analytics\ProjectorModals.tsx`、`src\analytics\BatchSliceSelector.tsx`、`src\analytics\physicsDiagrams\PhysicsDiagramStage.tsx`、`src\analytics\SwingBeltFlightAnimation.tsx`、`src\logPresentation.tsx`、`src\LogsObservatory.tsx`、`src\AmbientMonitorView.tsx`<br>3 个业务 `.css`：`src\analytics\analyticsPrint.css`、`src\desktop.css`、`src\styles.css` | `ui-integrator` | **已完成（`#19`）**：全量消灭第二节裸文本漏网点（含 `.transcript-original`、`trace-ok`/`trace-step-name`、`reasoningContent` 思考链）；清理全部长散文/元数据 `formulaByDefault` 误用并透传 `rubric.subject`；模板新建/详情页补 `<MaterialFormulaPreview />`；多答案拆项渲染防 `" / "` 误变分式；截断改用 `truncateMathSafeProse`；移除全部 3 处 `.katex *` 强覆写、打印 `overflow-x: hidden` 与 `1fr` 窄窗撑爆；`npm run build` Exit Code 0，3 组前端单测 26/26 全绿 |

---

## 五、实机验证、压力测试与收口追踪台账（持续更新）

### 5.1 自动化压力测试矩阵与隔离压测数据集（`@matrix-tester`，`#14` / `#18` / `#26` / `#30` / `#35` 全部通过）
- **专项对抗测试矩阵（9 大类 · 33 项深度用例）**：
  - 绝对路径：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\tests\formula-overhaul-matrix.test.tsx`
  - 同步契约更新：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\shared\formulaProtocol.test.ts`（L76-L83 按 `#10` 批准升级未闭合 `$` 后合法 `$$c = d$$` 正常解析契约，9/9 全绿）。
  - 覆盖范围：数学嵌套分式/多重根号/重积分求和连乘极限/分段函数 `cases`/矩阵行列式/区间希腊字母/高阶上下标与星号环境、物理矢量/量纲/微积分/电路电磁/中文下标、化学 `\ce`/`\pu`/可逆号/沉淀气体/同位素、多行 `aligned`/`gather`/黑板 `\\[4pt]`、Markdown 表格 `|v|`/`\|a\|`/代码块隔离/XSS 安全、货币 `$10`/`$5.50 ~ $12.80` 与纯文本防误判（`snake_case_id`/`2026/11/28`/`3/4`/`20 N/m`/`Part 2 / Unit 3 / well-known / and/or`）、JSON 控制字符损坏修复与主仓 1,892 条生产记录只读挖掘的截断评语/字面 `\n`（含 `\nv_x`、`\nR-R\cos\theta`）样本、500+ 帧 1~5 字符流式分片极端边界、`RichFormulaText`（GFM 表格/`javascript:` XSS/`streaming={true}`）及 `truncateMathSafeProse` 全定界符保护。
  - **最终全仓完整回归实证（`#35` 已 100% 全绿）**：
    - `npm test`（`vitest run`）：**Exit Code 0** — **114 passed | 6 skipped (120 test files)**、**948 passed | 125 skipped (1073 tests)**、**0 failed**（`tests\formula-overhaul-matrix.test.tsx` **33/33 全绿**、`server\learningAnalytics.test.ts` **18/18 全绿**（含 `$10^{-2}$` 数字底数幂回归保护）、`shared\formulaProtocol.test.ts` **9/9 全绿**）。
    - `npm run build`（`tsc -b && vite build`）：**Exit Code 0**。
    - `npm run build:server`（`tsc -p tsconfig.server.json`）：**Exit Code 0**。
    - `npm run build:electron`（`tsc -p tsconfig.electron.json` + `esbuild` 双 preload）：**Exit Code 0**。
    - Git 红线核查：`server/nextgenGrading/*`、`server/gradingEngine.ts`、`server/learningAnalytics.ts` 及 `.data/`、`tmp/` 均零修改、零入仓。
- **实机 UI 注入压测数据集（完全隔离于 `tmp/`，零触碰主仓 `.data`）**：
  - 构造脚本：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\scripts\seed-formula-stress-data.mjs`（`#26` 已清理 5 处 `String.raw` 多余反斜杠并显式置顶基线翻车记录 `1b7424ee-475c-4a80-8f08-6f2dcb4bfebc` 与 `64c8*`）
  - 压测数据目录（已 Git 忽略）：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\tmp\formula-stress-data`
  - 加载实证：8 套模板（置顶压测主模板 `f0000000-0000-4000-a000-000000000001` + 7 套真实历史精选模板含 4 套 L2 缓存与截断评语/控制符损坏样本）、6 条完整压测记录（NextGen 盲审/结构槽/涂改/Stage 3 仲裁/人工复核/OCR/截断评语）+ 同库基线翻车记录 `1b7424ee-475c-4a80-8f08-6f2dcb4bfebc`，L2 缓存校验 `hasL2: true, isL2Stale: false`。

### 5.2 实机视觉巡检与截图验收（`@visual-verifier`）
- **Round 1（改造前基线巡检 — 已完成，`#13`）**：
  - **通道恢复记录**：在当前工作树执行 `npm ci --prefer-offline` 补齐依赖，并通过 daemon 托举 `Wait-Process -Id $ready.workerPid` 绕开 Windows Job Object 回收；`1546×923 @ 1.25x` 与 `1180×720` 双视口畅通（`visible:false`、`focused:false`、`renderer.ready:true`、`hasElectronHost:true`），停止后零孤儿进程、零修改主仓 `.data`。
  - **基线截图目录**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\tmp\ui-inspection\formula-baseline\2026-11-28T11-00-51-800Z\screenshots`
  - **实机视觉与 DOM 确诊 5 类真实基线缺陷**：
    1. **【严重】裸露 `$\theta$` 与字面 `\n` 导致卷面推导大面积崩毁**（`/analytics/b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb`）：`<em class="trace-ok">` 与 `<span class="trace-step-name">` 裸露 `求出圆心角$\theta$`（3 处）；样本 `#278` 推导摘录含字面 `\n` 导致分词断裂、满屏裸露 `\sqrt{\frac{\mu_0`、`g}{2}}\nv_x = ...`、`y\nE_{kC}`。
       - 实证截图：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\baseline-24-analytics-raw-sqrt.png`
    2. **【严重】A4 打印黑板板书上下标与分式严重畸变**（`/analytics-print/b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb/full_report`）：`.a4-print-chalkboard-body .katex * { font-size: 11.2px; line-height: 1.65; }` 强覆写导致 `v_B^2`、`v_0^2`、`2\mu_0 g x_0 - \mu_0 g x_0` 上下标膨胀至正文同大，分式 `1/2` 挤扁。
       - 实证截图：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\baseline-20-print-b867-chalkboard.png`
    3. **【严重】批改记录详情 `.transcript-original` 裸露完整 LaTeX**（`/history/1b7424ee-475c-4a80-8f08-6f2dcb4bfebc`）：2 处 `<strong class="transcript-original">` 原样展示 `(1) \bar{\mu} = \frac{\mu_0}{2} ...` 等整段 LaTeX。
    4. **【中危】漏渲染与单位/下标正斜体不一致**（`/analytics-print/43de5ef4-e0e6-4f25-aa04-976a52f889ea/full_report` & `/history/1b74...`）：高频错答中 `F = 11N` 漏渲染；`20N` 单位 `N` 呈斜体与正体不一致；`h_{max}` 下标 `max` 呈斜体而非 `\mathrm{max}`。
       - 实证截图：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\baseline-22-print-43de-chalkboard.png`
    5. **【中危】首屏 `KaTeX_Main` 字体 FOIT 隐身**（首次打开 `/analytics`）：`font-display: block` 导致 `KaTeX_Main` 未就绪前数字与运算符（`=`、`-`、`0`、`2`、`3`）瞬间隐身，需在渲染入口预加载核心字体或统一字体就绪策略。
       - 实证截图：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\baseline-04-analytics.png`
- **Round 2（改造后全界面实机视觉回归 — 拦截 3 项实机视觉缺陷 + 1 项脚本瑕疵，`#23`）**：
  - **全量截图目录**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\tmp\ui-inspection\formula-verify\2026-11-28T11-27-13-659Z\screenshots`（`formula-verify` 会话已干净停止）
  - **本轮实机肉眼确认通过项**：
    - 模板详情 + 编辑实时预览 + GFM 表格（`|v|` 与 `\|\vec{a}\|`）+ 货币（`$10`/`$5.50 ~ $12.80`）/代码隔离 + 柔态 Tier 3 降级（无红字丑框）：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\v04-stress-template-edit-preview.png`
    - 批改记录详情（195 & 162 处 KaTeX 0 报错/0 溢出，化学 `\ce`/`\pu`/可逆号/沉淀气体/同位素/划改笔迹/人工复核备注）：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\v07-stress-record-002.png`
    - 原基线翻车项核销：首屏 `KaTeX_Main` FOIT 彻底根除；`/analytics/b8670dcb-...` 原 7 处裸 `$\theta$` 与字面 `\n` 断式清零（`rawLatexHits: 0`）；A4 打印黑板上下标比例恢复正常；`1180×720` 最小窗口布局无溢出。
  - **本轮拦截的 3 项实机视觉缺陷 + 1 项压测脚本微调（打回修复中）**：
    1. **【严重 → `@engine-architect`】`PedagogicalMathProse` 未包裹数学探测误吞英文普通短语、`and/or` 与 `snake_case_id` 并误转分式/下标**：
       - 讲评定调（`/analytics/f0000000-0000-4000-a000-000000000001`）：`Part 2 / Unit 3 / well-known / snake_case_id / 2026/11/28 / 20 N/m` 被误转为 `Part \frac{2}{U}nit \frac{3}{w}ell-\frac{known}{snake}_case_id ...`
       - 实证截图：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\v10-stress-analytics-top.png`
       - A4 打印原题（`/analytics-print/f0000000-0000-4000-a000-000000000001/full_report`）：`Part 2 · Unit 3 · well-known · and/or · snake_case_id` 被误转为 `\frac{and}{or}` 与下标 `snake_case_id`
       - 实证截图：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\v16-print-stress-chalkboard.png`
    2. **【严重 → `@ui-integrator`（`desktop.css`/`analyticsPrint.css`）+ `@engine-architect`（`formula.css`）】A4 打印黑板与学情黑板板书出现滚动条并横向截断末尾公式**：
       - `/analytics-print/b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb/full_report`「建议黑板正误对照板书」第二行出现横纵滚动条将行尾 `x_0` 截断为 `mg x`；`/analytics/f0000000-...` 深色板书 3 行亦出现突兀小纵向滚动条。
       - 实证截图：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\v17-print-b867-chalkboard-fixed.png`
    3. **【中危 → `@ui-integrator`】课堂投屏弹窗 `ProjectorModals.tsx`「本问参考标准答案」多答案仍用 `/` 硬拼未拆项**：
       - 实证截图：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\v13-stress-projector-modal.png`
    4. **【测试数据微调 → `@matrix-tester`】**：`scripts\seed-formula-stress-data.mjs` L258/L620/L628/L872/L954 在 `String.raw` 内多写了 `\` 导致 `` \`$a+b$\` `` 带字面反斜杠，需清理并重跑数据集（同步纳入 `1b7424ee-475c-4a80-8f08-6f2dcb4bfebc`）。
- **Round 3（复验 — 核销 Round 2 核心缺陷并拦截最后 2 处底层尾项，`#27` / `#28` / `#31`）**：
  - **修复落地**：
    - `ui-integrator`（`#27`）：在 `analyticsPrint.css` 与 `desktop.css` 中消除 `.chalkboard-line` 滚动条及行尾裁切；在 `ProjectorModals.tsx` & `LearningAnalyticsPage.tsx` 实现课堂投屏多参考答案按条分项渲染（`答案 1` / `答案 2`）。
    - `engine-architect`（`#28`）：`PedagogicalMathProse.tsx` 与 `Formula.tsx` 先剥离 `snake_case` 再检测裸公式；`shared/formulaNormalizer.ts` 收紧斜杠转分式防止 `and/or`/`2/Unit` 误伤；`src/formula.css` 移除 `.chalkboard-line` 的 `overflow-x: auto; overflow-y: visible;` 与行内 `white-space: nowrap`。
  - **全量截图目录**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\tmp\ui-inspection\formula-verify-r3\2026-11-28T11-36-59-701Z\screenshots`
  - **本轮实机确认通过项**：A4 打印黑板零滚动条/零裁断/精准上下标（`r3-06-print-b867-chalkboard.png`）、深色板书零竖滚（`r3-02-stress-analytics-chalkboard.png`）、课堂投屏分项参考答案（`r3-03-stress-projector-modal.png`）、原题 `and/or` & 化学 `\ce`/`\pu`（`r3-05-print-stress-question-chem.png`）、同库原基线翻车记录 `/history/1b7424ee-475c-4a80-8f08-6f2dcb4bfebc` `.transcript-original` 清零（119 KaTeX / 0 rawLatexHits）。
  - **本轮拦截最后 2 处底层解析尾项**（截图 `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\r3-01-stress-analytics-top.png`）：
    1. 服务端 `server\learningAnalyticsProse.ts` 中 `wrapUndelimitedLatexInProse` 未先剥离 `snake_case_id`，导致含 `20 N/m` 的连续斜杠串被预包进 `$...$`；
    2. 真实记录 `h_m-h_c=\frac{1}{2}gt_1^2\nR-R\cos\theta=h_c` 中字面 `\nR` 未被 `unescapeAnalyticsLineBreaks` 还原为换行导致 2 处裸露。
  - **尾项收口（`#33` / `#34`）**：`engine-architect` 同步修复 `server\learningAnalyticsProse.ts`（先剥离 `snake_case` + 保护 `\ce`/`\pu` + 保留 `$10^{-2}$` 数字底数幂）与 `shared\analyticsProse.ts`（还原 `\n` 后紧跟大写物理量/小写变量的字面换行）；`matrix-tester` 补齐回归门禁并验证 948/948 全绿。
- **Round 4（终轮全绿签收 — 100% 零缺陷通过，`#36`）**：
  - **全量截图目录**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\tmp\ui-inspection\formula-verify-r4\2026-11-28T11-43-23-481Z\screenshots`（全部 4 轮后台 Electron 会话均干净停止、0 孤儿进程、0 改动主仓 `.data`）
  - **关键实测指标**：
    - `/analytics/f0000000-0000-4000-a000-000000000001`（`1546×923` & `1180×720`）：`katexWithSnake: []`（0 误判），数学/物理/化学 `\ce`/`\pu`、货币 `$10`/`$5.50 ~ $12.80`/`$100`、行内代码 `$a+b$` 与 `Part 2 / Unit 3 / well-known / snake_case_id / 2026/11/28 / 20 N/m` 共存无冲突；深色板书 `hasHScroll: false, hasVScroll: false`。
    - `/analytics-print/b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb/full_report`（桌面 & `1180×720`）：**243 KaTeX · 0 `katexError` · 0 `katexRed` · 0 `fallback` · 0 `rawLatexHits` · 0 `formulaOverflows` · 0 `brokenSubscriptRatios`**，黑板 `x_0` 完整且上下标比例精准。
    - `/history/1b7424ee-475c-4a80-8f08-6f2dcb4bfebc`：119 KaTeX、0 裸露 `.transcript-original`；其余模板详情/编辑预览、投屏/对比弹窗、批改记录与 `/logs` 均已逐张肉眼审图签收零缺陷。
  - **终轮全绿核图证据（全部绝对路径）**：
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\r4-09-stress-analytics-headline-clean.png`
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\r4-02-stress-analytics-chalkboard.png`
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\r4-03-stress-projector-modal.png`
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\r4-05-print-b867-chalkboard.png`
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\r4-06-history-1b74.png`
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\72fe2029-d750-409e-b2ba-e46edd321856\r4-08-narrow-print-b867.png`

### 5.3 活文档同步更新清单（`@auditor`，最终验收通过后已完成）
- [x] `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\docs\architecture-and-invariants.md` — 已增补四层单真源公式渲染架构、组件选型与传参红线、统一 `mhchem` + 零红字降级、CSS `.katex *` / `overflow` 禁令及 `KaTeX_Main` 字体预热不变量
- [x] `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-formula-rendering--0c1089fd227c11a3\docs\background-ui-inspection.md` — 已增补 Windows 非持久命令退出时通过常驻进程托举 `$ready.workerPid` 防 Job Object 提前回收的实操说明，以及公式压测数据集 `--data-dir tmp/formula-stress-data` 巡检指引
- [x] 注：`AGENTS.md` 当前不存在于本工作树根目录（已实证核验，按要求如实记录未强建）。
