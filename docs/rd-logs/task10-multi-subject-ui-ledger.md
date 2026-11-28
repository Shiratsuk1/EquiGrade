# Task 10 研发日志：衡准（EquiGrade）全学科全套前后端与桌面交互逻辑适配

- **分支**：`feat/multi-subject-ui-full-adaptation`（基于 `master @ c0a3737`）
- **日期**：2026-11-29
- **目标**：打通 9 大学科（物理/数学/化学/生物/语文/英语/历史/政治/地理）与 5 大评分范式从后端建标/整卷导入/模板库 SQLite 元数据到前端新建、编辑、全范式预览、批改结果详情与明暗液态玻璃主题的全套可视化交互适配，同时严格保证未声明 `subject` 的历史物理模板与默认物理建卷路径 100% 零退化。

---

## 一、核心交付清单

### 1. 共享多学科元数据与确定性自动识别引擎（`shared/multiSubjectHelpers.ts`）
- 定义 9 科中文展示元数据（理/文分组、语义色系、学科说明）、5 大评分范式教师友好中文文案及一行说明、4 种答题纸样式元数据与按需显隐规则 `shouldShowPaperStyleSelector`。
- 实现轻量、确定性高优先级 `detectSubjectAndParadigm(...)`：支持试卷标题/题干/答案特征识别 9 科、自动推荐范式与纸张样式（语文 800 字作文 → `grid_800`、英语写作 → `four_line_english`、作图题 → `blank`）；特征不足或跨科模糊时安全回落 `physics` 并在 `warnings` 明确提示教师核对。
- 提供纯函数 `describeSubquestionPolicy(...)`（动态准确描述 `full_credit` / `process_required` / `any_k_cap` / `best_of_paths` / `band_matrix` 规则）与 `filterTemplatesByCriteria(...)`（旧无标模板默认归入物理）。

### 2. 后端 API、整卷导入与 SQLite 模板元数据贯通
- **`server/multiSubjectRequest.ts` & `server/index.ts`**：
  - `POST /api/rubrics/structure` 接收并校验可选 `subject`（9 科 + `"auto"`）、`gradeLevel`（兼容 `high_school`/`middle_school`）、`gradingParadigm`（5 范式 + `"auto"`）、`paperStyle`（兼容 `plain`/`diagram_sheet`）；未传字段时保持原版物理零退化路径；`subject === "auto"` 走确定性识别并合并校验警告。
  - `POST /api/documents/parse-paper`（并注册兼容别名 `POST /api/templates/parse-paper`）支持传入整卷 `subject`（或 `"auto"`），输出卷级 `detectedSubject` 与逐题 `detectedSubject` / `detectedParadigm` / `detectedPaperStyle`。
  - `POST /api/templates/import-paper` 支持整卷学科元数据与 `overrides` 单题级 `subject` / `gradingParadigm` / `paperStyle` 覆盖。
- **`server/examPaperImporter.ts`**：
  - 扩充 `LARGE_SECTION_RE` 与 `SMALL_SECTION_RE` 以准确识别语文/英语/文综大题标题（如 `写作` / `作文` / `现代文阅读` / `名篇名句默写` / `语法填空` 等），消除跨大题标题串题污染。
  - `importExamPaperTemplates` 逐题合并覆写参数并完整透传至 `structureRubric()`，落库自带精确学科与范式元数据。
- **`server/workflows.ts`**：
  - 修复 `refineRubric` 中当模型返回 `null/undefined` 可选字段时可能覆盖 `original.subject` / `gradingParadigm` / `paperStyle` 的潜在风险，确保 AI 对话完善后多学科元数据 100% 保留。
- **`shared/types.ts`、`server/historyPayloadCodec.ts`、`server/historySqliteStore.ts`**：
  - 扩展 `GradingTemplateSummary` 增量可选字段 `subject?: SubjectId`、`gradingParadigm?: GradingParadigm`、`paperStyle?: PaperStyle`。
  - `historySqliteStore.ts` 的 `templateRowToSummary` 与 `insertTemplate` 直接从 `rubric_json` 轻量投影返回上述字段，零 SQLite Schema 变更、零破坏 WAL 与切卷性能。

### 3. 前端与桌面端全范式可视化适配
- **`src/MultiSubjectComponents.tsx`**：统一封装 `SubjectBadge`、`ParadigmBadge`、`PaperStyleBadge`、`SubjectParadigmSelector`、`SubquestionPolicyBar`（含分档评分矩阵表、全局扣分/封顶清单、互斥解法路径条）及 `SubquestionResultMultiSubjectMeta`（批改结果分档命中、扣分明细、择优路径与封顶提示）。
- **`src/App.tsx`**：
  - `GradingWorkspace` 与 `RubricReview` 接入学科/范式/纸张样式联动选择与回显；`RubricReview` 移除硬编码物理终值文案，全面切换为 `SubquestionPolicyBar`；`ResultDetail` 与 `GradingReliabilityPanel` 适配 `bandResult`、`pathScores`、`anyKCapApplied` 以及 `capped_by_any_k_rule` / `not_selected_alternative_path` 处置文案，全链路透传 `subject` 保护文科渲染。
- **`src/DesktopApp.tsx`**：
  - `TemplateTable`（`/templates`）：新增「按学科筛选」下拉框与每行学科/范式徽标（旧无标模板优雅显示「物理」），标题 `MathText` 传递 `subject`。
  - `TemplateCreatePage`（`/templates/new`）与 `TemplateDetailPage`（`/templates/:id`）：新增学科↔评分方式联动选择器与按需答题纸样式选择器；支持在不手改 JSON 的前提下修改学科/范式/纸张样式并同步至 AI 修订与版本保存；逐问展示 `SubquestionPolicyBar` 与分档矩阵。
  - `ExamPaperBatchImportPanel`（`/templates/new?mode=paper`）：步骤 1 新增「整卷所属学科」选择，步骤 2 每题卡片支持查看/微调学科、评分方式与答题纸样式并完整透传至 `/api/templates/import-paper`，步骤 3 展示入库学科/范式徽标。
- **`src/desktop.css` & `src/darkThemeContrastContract.test.ts`**：
  - 完整补充浅色与 `[data-theme="dark"]` 液态玻璃暗色样式覆盖及 WCAG AA 对比度合约测试。

---

## 二、五道门禁与隔离实机 Electron 视觉验收记录

1. **自动化单测与三端构建（全部 Exit Code 0）**：
   - 新增单测：`server/multiSubjectApiPlumbing.test.ts`（7 tests）、`src/multiSubjectUi.test.tsx`（4 tests）及 `src/darkThemeContrastContract.test.ts` 暗色多学科合约。
   - `npx tsc --noEmit`：Exit Code 0
   - `npm test`：137 passed | 6 skipped（1146 passed | 125 skipped）
   - `npm run build`：Exit Code 0
   - `npm run build:server`：Exit Code 0
   - `npm run build:electron`：Exit Code 0
2. **隔离实机 Electron 明暗双态视觉自验**：
   - 使用隔离测试数据目录（未触碰主仓及主仓 `.data/`）运行 `scripts/ui-inspect.mjs --session ms-verify`（隐藏窗口、随机端口）。
   - 通过真实主题切换按钮验证 **浅色 + 暗色** 双态下 `/templates`、`/templates/new`（切换语文→分档作文→800 字方格纸联动）、`/templates/new?mode=paper`、`/templates/<chinese-essay-id>`（分档矩阵表 + 全局扣分 + 内联学科编辑器）。
   - 核验结果：**0 控制台错误、0 横向溢出（8/8 场景 `overflow: 0`）、暗色模式无刺眼白块且文字高对比清晰**。
   - 会话结束后执行 `stop`，清理临时目录并确认 `ZERO_ORPHANS_CONFIRMED`。
