# 衡准 EquiGrade · 任务 1：多学科评分架构落地与长期自主攻坚台账

> **工作树路径**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-multi-subject-pika-46c4544ab2eb7a38`
> **基准分支 / 提交**：`feat/multi-subject-pika-architecture`（基于 `master` `42f6a9c`）
> **创建时间**：2026-11-28 18:56 (+08:00)
> **主控主管**：Swarm Coordinator（Gemini 4 Neon High）

---

## 一、蜂群组织与职责隔离矩阵

| 成员名 | 隔离模式 | 核心职责与文件所有权 | 角色隔离属性 |
|---|---|---|---|
| `arch-core` | `share` | `shared/subjectPacks/*` 核心契约与物理参照包、`shared/types.ts`、`shared/modelPrompts.ts`、`server/gradingEngine.ts`、`server/schemas.ts`、`server/workflows.ts`、`server/nextgenGrading/*` | 架构/内核实现 |
| `pack-stem` | `share` | 数学/化学/生物模块化 Pika 知识库（`shared/subjectPacks/packs/{math,chemistry,biology}.ts`）与本地校验器（`server/nextgenGrading/verifiers/{math,chemistry,biology}Verifier.ts`） | 学科包实现 |
| `pack-lang` | `share` | 语文/英语模块化 Pika 知识库（`shared/subjectPacks/packs/{chinese,english}.ts`）与本地校验器（`server/nextgenGrading/verifiers/{chinese,english}Verifier.ts`） | 学科包实现 |
| `pack-humanities` | `share` | 历史/思想政治/地理模块化 Pika 知识库（`shared/subjectPacks/packs/{history,politics,geography}.ts`）与本地校验器（`server/nextgenGrading/verifiers/{history,politics,geography}Verifier.ts`） | 学科包实现 |
| `sample-gen` | `share` | 全学科出题、锁定 Rubric 与 Codex `gpt-image` 模拟答卷生成（`test-fixtures/multi-subject-visual/{rubrics,images,manifests}`），严格划分 Dev / Holdout | 独立出题/生图 |
| `image-qc` | `share` | 独立像素级看图核验与 Ground Truth 校准（`test-fixtures/multi-subject-visual/verified-manifests/`） | 独立核图校准 |
| `eval-bench` | `share` | 自动化评测脚本（`scripts/eval-multi-subject.ts`）与衡准真实端到端阅卷闭环压测（`docs/rd-logs/eval-reports/`） | 独立评测验收 |
| `phys-guard` | `inherit` | 物理零退化回归基线建立、每次合入 diff/边界审查与物理回归签字放行 | 独立审验/回归保护 |
| `monitor` | `inherit` | 蜂群停滞巡检守护 | 停滞监护 |

---

## 二、现状审计摘要（基于 `42f6a9c` 启动核实）

- `confirmed` 已有底座：`shared/subjectPacks.ts` 已定义 9 学科枚举与基础静态配置；`server/gradingEngine.ts` 已落实 `process_required`、`any_k_cap`、`best_of_paths`；`server/nextgenGrading/` 内已有初版 `mathExpressionVerifier.ts` 与 `chemistryVerifier.ts`。
- `confirmed` 待补齐核心缺口：
  1. **模块化 Pika 知识库体系缺失**：当前 `shared/subjectPacks.ts` 仅为扁平单文件一句话摘要，尚未拆分为可独立替换/维护的学科 Pika 知识库与校验插件注册中心。
  2. **NextGen 引擎仍硬编码高中物理**：`shared/modelPrompts.ts`、`server/nextgenGrading/index.ts`、`visualComposer.ts`、`inkReconciler.ts` 均未注入 `(subject, gradingParadigm)` 与学科 Pika 公理；`buildCompactRubricForPrompt` 未透传 v3 聚合/分档/模块边界字段；选择题域硬编码 `^[A-F]{1,6}$`；缺格子纸/四线三格视觉预处理及 `point_matching` / `rubric_band_essay` / 跨科 `visual_diagram` 完整编排。
  3. **`band_matrix` 与 `GlobalDeductionRule` 未在 `server/gradingEngine.ts` 落地**，且缺 `keypoint_hallucination_audit`、`band_score_inconsistency`、`word_count_threshold_audit` 冲突触发器。
  4. **全学科真实视觉测试数据集与自动化真实闭环评测体系尚未建立**（需通过 Codex `gpt-image` 生成 + 独立像素核图 + 衡准真实端到端链路多轮实测）。

---

## 三、物理零退化回归基线

- **主仓只读 `.data` 真实物理资产盘点（`phys-guard` 核实，零写入）**：
  - 分片 `history-records/` 共 18 个模板、**1,892 份真实物理批改记录**（1,866 `completed` / 26 `needs_review` / 506 NextGen / 473 含 `ocrAudit.rawJsonl`）。
  - 核心 NextGen 493 份生产基线（100% 原图在盘、0 报错、492/493 = 99.80% `completed`、1/493 = 0.20% `needs_review`、9/493 = 1.83% 触发 Stage 3）：9.玻璃砖折射（82）、10.单摆受迫振动（82）、11.理想气体循环（82）、16.板块模型弹性碰撞（247）。
  - 专用回归集：`messy_small_test_set/manifest.json`（11 份极度潦草小题）、`evolution_bench/manifest.json`（139 份，65 份含 Ground Truth）。
- **回归脚本审计发现**：`scripts/benchmark-nextgen-large.mjs` L186/L267 硬编码 `.data`（忽略 `APP_DATA_DIR`）且仅查 `history.json` 未读分片，待后续专项修复；`benchmark-nextgen.mjs` 与 `replay-cached-large-question.mjs` 兼容 `APP_DATA_DIR` 隔离副本来跑。
- **Tier 1 静态与单测基线（`phys-guard` 已实测确认，HEAD `42f6a9c`）**：
  - `npx tsc -b`：Exit 0（23.54s）
  - `npx tsc -p tsconfig.server.json`：Exit 0（3.21s）
  - `npx tsc -p tsconfig.electron.json`：Exit 0（2.10s）
  - `npx vitest run`：Exit 0（11.69s），**113 passed | 6 skipped（119 文件）**，**915 passed | 125 skipped（1040 用例），0 failed**
  - `node scripts/benchmark-nextgen.mjs --synthetic --dry-run --presets Full`：Exit 0（433ms，24 份合成物理卷 6 类产物完整落盘）
- **Tier 2 扩大真实物理生产回归（`phys-guard` 实测，Round 2 合流 `2989bde`，只读隔离 `.data` 副本，主仓零写入，`本机 AGY ACP` `gemini-4-neon-low`）**：
  - **高难潦草物理小题全量 11 份（Real Student Physics Regression，`messy_small_test_set/manifest.json`，preset=`Full`）**：**Exact Match = 8/11（72.73%）| MAE = 0.5455 | Washout FPR = 0.00%（0/17）| PDE = 0.00% | needs_review = 1/11（9.09%）| 0 报错**（3 份非精确均为极端污损/连笔的保守欠分或安全转复核，零洗白误放行）。
  - **生产物理大题分层 6 份（Real Student Physics Regression，`16.板块模型与弹性正碰综合问题` 12 分，`Direct-First`）**：**4 份常规分层对照 4/4（100%）逐小问精确一致**（`0/12`、`4/12`、`6/12`、`12/12`）；2 份原仲裁/复核边界卷复现同一仲裁触发（`3->2`、`4->6`），0 报错，completed 6/6（100%）。
  - 静态与单测：三套 `tsc` 全 Exit 0，`vitest` 127/128 + `historyStore.test.ts` 29/29 全绿（**1021 passed**），跨蜂群边界（任务 2/3/6）100% 干净。

---

## 四、工具状态与阻塞台账（全局规则 1 严格追踪）

| 时间 | 涉及工具/环节 | 状态 | 报错与复现条件 | 已尝试恢复措施 | 受影响环节 | 是否需用户介入 |
|---|---|---|---|---|---|---|
| 2026-11-28 18:56 | 原生 `/swarm` 编排 | 正常 | 无 | 已创建 9 成员蜂群 | 无 | 否 |
| 2026-11-28 19:10 | Codex `gpt-image` (`codex-cli 0.172.0` 内置 `image_gen`) | **实测正常** | 无（原生内置 `image_gen` 直接生成真实手写模拟图） | `sample-gen` 已实测生成 Wave 1 Batch A（数/语/化/生 16 张 + 8 科 22 份 Rubric v3，`c6448b3`）交 `image-qc` 独立核图；Batch B（英/史/政/地 16 张）并行生成中 | 视觉测试集生成全线打通 | 否 |
| 2026-11-28 19:23 | 衡准真实批改模型配置（`本机 AGY ACP`） | **已根因修复并全线实测稳定** | 此前报 `Authentication required` 系 T3 宿主注入 `AGY_ACP_FORCE_FILE_STORAGE`/`SSH_CONNECTION`/`SSH_CLIENT`/`SSH_TTY`/`GEMINI_HOME` 导致 `agy.exe` 误判 SSH 跳过 Windows Credential Manager 中 `cloudstayapi@gmail.com` 凭据 | `arch-core` 在 `server/agyAcpClient.ts` 新增 `buildAgyAcpSpawnEnv` 剥离上述 5 个环境变量并补 17/17 单测 | 衡准默认生产配置（Gemini 4 Neon 20x）在全部 3 轮多学科评测与物理回归中 0 报错跑通 | 否 |
| 2026-11-28 20:20 | 备选实网渠道 `ep-abfe3408`（ECPA `gpt-6.2-sol`） | 临时限流（已切换） | 跨模型测试期间报上游 Codex 429 冷却（`model_cooldown: usage_limit_reached, reset_time: 3h3m`） | 按预案切至配置内备选 `ep-da6eb4ff`（NIKO GPT `gpt-6.2-sol`），8/8 全部成功 | 跨模型验证未受阻塞；主通道 `本机 AGY ACP`（Gemini 4 Neon）全程零报错 | 否 |

---

## 五、各学科多轮真实端到端实验记录

> 注：本节严格区分 **「合成答卷测试成绩（Synthetic）」** 与 **「真实学生答卷测试成绩（Real）」**，以及 **Dev 集** 与 **Holdout 保留集**。

### Round 1 · Synthetic Visual Benchmark（Dev 40，Wave 1+2，衡准真实 `本机 AGY ACP` / `gemini-4-neon-low` 全链路）
- **基线版本**：`5d9975e`（报告：`docs/rd-logs/eval-reports/round1-dev-acp-neon.md` & `round1-dev-acp-neon-direct16.md`，Holdout 16 保持 100% 盲测隔离未触碰）
- **整体指标（`blind=on`，40/40 成功，0 报错）**：
  - **Exact Match = 82.50% (33/40)** | 小问级 Exact = 87.93% (51/58) | 误差 ≤1 分 = 92.50% | **MAE = 0.338**（归一 3.41%）| **QWK = 0.9629**
  - **Washout FPR = 0.00% (0/8)** | **证明短路误判率 = 0.00% (0/1)** | Stage 3 升级率 = 25.00% (10/40) | `needs_review` = 17.50% (7/40) | 卷均耗时 29.37s | 卷均 Tokens 23,589（缓存命中 37.94%）
- **按范式**：`atomic_blank` **12/12 (100%)** | `stepwise_derivation` **3/3 (100%)** | `visual_diagram` **4/4 (100%)** | `point_matching` **13/15 (86.67%)** | `rubric_band_essay` **1/6 (16.67%, QWK 0.9819, MAE 1.000)**
- **按学科**：`math` **6/6 (100%)** | `chemistry` **5/5 (100%)** | `biology` **5/5 (100%)** | `geography` **5/5 (100%)** | `chinese` **4/5 (80%)** | `history` **3/4 (75%)** | `politics` **3/5 (60%, QWK 0.7500)** | `english` **2/5 (40%, QWK 0.9878)**
- **双模式同批 16 份对照（`blind=on` vs `blind=off` Direct-First）**：
  - `blind=on`：Exact 12/16 (75.00%) | MAE **0.5313** | AvgCalls 2.13 | AvgDur 31.33s | AvgTokens 23,570
  - `blind=off`：Exact 12/16 (75.00%) | MAE **0.9063**（+70.58%）| AvgCalls 1.25（-41.3%）| AvgDur 24.71s（-21.1%）| AvgTokens 9,304（-60.5%）
- **Round 1 暴露的 7 项源码级根因（已全部在 Round 2 修复并实证生效）**：
  - `arch-core`：Bug A（`gradingEngine.ts:451` `satisfied` 丢弃模型部分分 `modelScore`）、Bug B（`gradingEngine.ts:711` `word_count_shortfall` 忽略固定 `deductAmount`）、Opt C（Stage 3 高置信度消解后清理残留 `word_count_threshold_audit` 假 `needs_review`）及额外揪出的 `studentTranscription` 2× 重复拼接根因。
  - `pack-humanities`：Bug D（`politicsVerifier.ts` 纯定性点误强制双层绑定 + 哲学实践观词表缺失 + `NEGATIVE_SIDE_REGEX` 漏匹配 `局限/不能完全`）、Bug E（`principle_only` 恒定下发 `pointScoreCap` 双保险）、Bug F（`historyVerifier.ts` 将括号举例 `（如汉代……唐代……）` 误解析为单一朝代硬隔离导致 `direct16` 中 `w1_hist_03` 8 分归零，以及无扣分规则误触发字数审计）。
  - `pack-lang`：Bug G（`englishVerifier.ts` 对远低于底线的清晰短文误触发临界字数 Stage 3）+ 观察 H（作文五档顶格满分校准）。

### Round 2 · Synthetic Visual Benchmark（Dev 全量 56 份 + Direct-16 对照，衡准真实 `本机 AGY ACP` / `gemini-4-neon-low` 全链路，72/72 0 报错）
- **评测版本**：`2989bde`（报告：`docs/rd-logs/eval-reports/round2-dev40-acp-neon.md`、`round2-wave3-hard16-acp-neon.md`、`round2-direct16-acp-neon.md`，Holdout 24 继续保持 100% 盲测隔离）
- **Part A · Dev 40（`blind=on`，较 Round 1 定量对比）**：
  - **Exact Match**：`82.50% (33/40)` → **`97.50% (39/40)`**（Δ = +15.00%，相对 +18.18%，**明显提升**；6 修 0 退；小问级 **98.28% 57/58**）
  - **MAE**：`0.338` → **`0.050`**（相对 **-85.19% 大幅改善**）| **QWK**：`0.9629` → **`0.9995`**（+3.80%）
  - **Washout FPR = `0.00% (0/8)`** | **证明短路误判率 = `0.00% (0/1)`**
  - **Stage 3 升级率**：`25.00%` → **`15.00%`**（-40.0%）| **`needs_review`**：`17.50%` → **`7.50%`**（-57.1%）| **卷均 Tokens**：`23,589` → **`13,378`**（-43.3%）
  - **分科**：7/8 科 **100.00% EXACT**（数 6/6、化 5/5、生 5/5、语 5/5、史 4/4、政 5/5、地 5/5；英 4/5 仅剩 `w2_eng_cont_06` 跑题读后续写 `2/25 vs 4/25`，均严守 `<=10` 封顶）。
- **Part B · Wave 3 Hard Adversarial Dev 16（`blind=on`，首次高难对抗盲测）**：
  - **Exact Match = `100.00% (16/16)`**（小问级 **24/24 = 100.00%**）| **MAE = `0.000`** | **QWK = `1.0000`** | **Washout FPR = `0.00% (0/5)`**
  - 关键门禁全命中：`w3_math_01` `best_of_paths`（path_geom 4 未选 / path_vector 6 选中 → 6/6）、`w3_pol_02` 价值红线 0/6 + 100% 强制 `needs_review`、`w3_bio_02` 缺对照 50% 硬封顶、热化学 ΔH 2× 缩放、离子电荷不守恒、英语 `\`+`^`+英式变体与连笔 `modem`/`faund`、历史整段照抄/结论复读均 100% 命中。
  - **合并 Dev 全量 56 份**：**55/56 = 98.21% EXACT**。
- **Part C · Direct-16（`blind=off`，较 Round 1 定量对比）**：
  - **Exact Match**：`75.00% (12/16)` → **`93.75% (15/16)`**（Δ = +18.75%，相对 **+25.00% 大幅提升**；3 修 0 退；卷均 1.19 calls / 21.33s / 7,932 Tokens，较 `blind=on` 省 Token -40.7%）；`w1_hist_03` 由 `4/12` 完全恢复 `11/12`。
- **Round 2 审计新检出 1 项轻缺陷（已在 Round 3 修复并实证消除）**：`geographyVerifier.ts` 对含背景“等压线”字样的风向作图题误归类为 `isoline`，导致满分风向图 `w2_geo_diag_04` 无故触发 Stage 3 与 `needs_review`；由 `pack-humanities`（`790a117`）修复。

### Round 3 · Synthetic Visual Benchmark（锁定盲测集 Holdout 24 + 地理定向复验 + 跨模型泛化，衡准真实全链路，34/34 0 报错）
- **评测版本**：`6b0b16d`（报告：`docs/rd-logs/eval-reports/round3-holdout24-acp-neon.md`、`round3-geo-diag-recheck.md`、`round3-holdout-v2-crossmodel-gpt62.md`）
- **Part A · 锁定独立盲测集 Holdout 24（`holdout_v1` 16 + `holdout_v2` 8，100% 未见新题零调参，`本机 AGY ACP` `gemini-4-neon-low`，`blind=on`）**：
  - **Exact Match = `91.67% (22/24)`** | 小问级 Exact = **`94.59% (35/37)`** | 误差 ≤ 1 分 `95.83%`
  - **MAE = `0.167`**（归一 `2.78%`）| **QWK = `0.9666`** | **Washout FPR = `0.00% (0/9)`**（全库 80 张 Dev+Holdout 在 Gemini 4 Neon 上 **0.00% 零洗白**）
  - **Stage 3 升级率 = `8.33% (2/24)`** | `needs_review` = `8.33% (2/24)` | 卷均耗时 `24.62s` | 卷均 Tokens `12,479`（缓存命中 `63.30%`）
  - **分科**：**6/8 科 100.00% EXACT**（数 3/3、化 3/3、语 3/3 含“粟/栗”与“暮/莫”微距辨字、英 3/3 含 `goverment`/`Therfore`、史 3/3、地 3/3 含逆坡河流作图）；`atomic_blank` **13/13 (100%)**、`stepwise_derivation` **1/1 (100%)**、`visual_diagram` **1/1 (100%)**。
  - **仅余 2 例偏差（严格保持 Holdout 盲测纯洁性，不针对 Holdout 调参，留作后续通用校验器演进记录）**：
    1. `ho_pol_01`（`6 -> 3`）：教师模型已正确评满，`politicsVerifier.ts` 材料上下文实体提取对治理类实词与教材术语重叠过度过滤；
    2. `ho2_bio_01`（`4 -> 3`）：教师模型已精准给 `4/6`，`biologyVerifier.ts` 对多温度梯度**相互对照实验**（未出现“空白对照”字面量）保守触发对照组 50% 硬封顶。
- **Part B · 地理作图定向复验（`790a117`）**：
  - `w2_geo_diag_04`（4/4）与 `w3_geo_02`（2/4）**2/2 = 100.00% EXACT，Stage 3 = 0.00%，`needs_review` = 0.00%**，彻底消除 `isoline` 假阳性复核。
- **Part C · 跨模型泛化验证（Hard Holdout v2 8 份未见高难对抗卷，`NIKO GPT` `gpt-6.2-sol` vs `本机 AGY ACP` `gemini-4-neon-low`，`blind=on`）**：
  - **Gemini 4 Neon**：**Exact 7/8 (87.50%)** | MAE `0.125` | **Washout FPR `0.00% (0/3)`** | 均耗 `25.5s` / `13.5k` Tokens
  - **GPT-6.2 Sol**：**Exact 5/8 (62.50%)** | MAE `0.625` | QWK `0.6632` | **Washout FPR `66.67% (2/3)`** | 均耗 `57.96s` / `19.95k` Tokens（全链路零 Schema/协议报错，5 科复杂大题/作图精确通过，同时量化实证了 Gemini 4 Neon 在抗视觉先验洗白上的显著跨档优势）。

### 终局分层基准对比总表（严守 Synthetic vs Real 隔离）

| 评估维度 / 数据集 | 样本属性 | 规模 | Exact Match | MAE | QWK | Washout FPR | 证明短路 FPR |
|---|---|---:|---:|---:|---:|---:|---:|
| **Round 1 Dev（基线，Neon `blind=on`）** | 合成手写（Synthetic） | 40 | 82.50% (33/40) | 0.338 | 0.9629 | 0.00% (0/8) | 0.00% (0/1) |
| **Round 2 Dev 40（迭代后，Neon `blind=on`）** | 合成手写（Synthetic） | 40 | **97.50% (39/40)** | **0.050** | **0.9995** | **0.00% (0/8)** | **0.00% (0/1)** |
| **Round 2 Wave 3 Hard Dev（Neon `blind=on`）** | 合成手写（Synthetic） | 16 | **100.00% (16/16)** | **0.000** | **1.0000** | **0.00% (0/5)** | N/A |
| **Dev 全量合并（Neon `blind=on`）** | 合成手写（Synthetic） | 56 | **98.21% (55/56)** | — | — | **0.00% (0/13)** | **0.00%** |
| **Round 3 锁定盲测 Holdout 24（Neon `blind=on`）** | 合成手写（Synthetic · Blind） | 24 | **91.67% (22/24)** | **0.167** | **0.9666** | **0.00% (0/9)** | N/A |
| **物理高难潦草小题回归（Neon `Full`）** | **真实学生答卷（Real）** | 11 | 72.73% (8/11) | 0.5455 | 0.5448 | **0.00% (0/17)** | N/A |
| **物理生产大题 Q16 常规分层（Neon `Direct`）** | **真实学生答卷（Real）** | 4 (+2边界) | **100.0% (4/4 常规)** | 0.500/12 | — | **0.00%** | N/A |

---

## 六、关键架构决策与 Git 提交追踪

- `42f6a9c`：基线起点（`feat/multi-subject-pika-architecture`）。
- **2026-11-28 19:08（Board #14）**：`eval-bench` 完成多学科端到端真实评测运行器 `scripts/eval-multi-subject.ts`（分支 `swarm-eval-bench-32211fa7` @ `64bf47c`，`tsc --noEmit --strict` Exit 0），并完成只读 `.data` 全渠道视觉 + `json_schema` 连通性排查。
- **2026-11-28 19:10（Board #16）**：`sample-gen` 通过 `codex-cli 0.172.0` 内置 `image_gen` 生成 Wave 1 Batch A（数/语/化/生 16 张 Dev 真实手写模拟图 + 全 8 科 22 份 Rubric v3，分支 `swarm-sample-gen-bc20b7b3` @ `c6448b3`），已移交 `image-qc` 像素级独立核图；Batch B（英/史/政/地 16 张）生成中。
- **2026-11-28 19:13（Board #17）**：`pack-lang` 完成语文/英语模块化 Pika 知识库与本地确定性校验器及 27 个单测（分支 `swarm-pack-lang-42ba7927` @ `13943cc`，27/27 通过）。
- **2026-11-28 19:14（Board #18）**：`pack-humanities` 完成历史/政治/地理模块化 Pika 知识库与本地确定性校验器及 38 个单测（分支 `swarm-pack-humanities-7141cbd3` @ `4f22258`，`tsc` Exit 0，38/38 通过）。
- **2026-11-28 19:14（Board #19）**：`image-qc` 完成 Wave 1 Batch A（数学/语文/化学/生物 16 张 Dev 模拟手写答卷）逐张像素级独立核图与 Ground Truth 校准，**16/16 全部 accepted（0 退回）**（分支 `swarm-image-qc-e127f946` @ `3ab4ae1`）。
- **2026-11-28 19:15（Board #20）**：`pack-stem` 完成数学/化学/生物模块化 Pika 知识库与本地确定性校验器及 24 个新单测（分支 `swarm-pack-stem-db1b9abc` @ `d5a7a75`，`tsc` Exit 0，`server/nextgenGrading/` 83/83 全绿）。
- **2026-11-28 19:19（Board #21–#22）**：`sample-gen` 通过 `codex-cli 0.172.0` 内置 `image_gen` 完成全 8 科大规模手写数据集生成：**30 份 Rubric v3 + 56 张模拟答卷图（Dev 40 张 + 独立 Holdout v1 16 张）**，覆盖全 5 大范式与 4 种计分聚合（分支 `swarm-sample-gen-bc20b7b3` @ `31ca430`）；已全部移交 `image-qc` 独立像素级核图校准。
- **2026-11-28 19:19（Board #23）**：`arch-core` 完成第一阶段公共架构、模块化 Pika 注册中心、物理黄金参照包、`band_matrix` + `GlobalDeductionRule` 计分权威、L0/L1/L2 单科隔离提示词装配与 NextGen 五大范式内核（分支 `swarm-arch-core-643e19f7` @ `849bf69`；三套 `tsc` 全 Exit 0；`vitest` 114 文件 / 924 用例全绿，物理零回归）。
- **2026-11-28 19:21（Board #25）**：`phys-guard` 完成 `arch-core` 独立审查：物理零退化与跨蜂群边界 **PASS**，同时检出 2 项高危多学科缺陷（① `pointScoreCap` 复用 `pointScoreOverrides` 会把 0 分点误抬高为封顶分；② 多学科建标/修订 JSON Schema 在 `strict: true` 网关下缺 `required` 会报 HTTP 400）；`arch-core` 已同步在合入三组学科包时一并修复。
- **2026-11-28 19:22（Board #26）**：`image-qc` 完成 Wave 1 Batch B（16 张）与 Wave 2 进阶作图/边界套件（8 张）逐张像素级独立核图校准，**24/24 全部 accepted（累计 Dev 全 8 科 40/40 放行）**（分支 `swarm-image-qc-e127f946` @ `a319ba2`）。
- **2026-11-28 19:27（Board #28）**：`image-qc` 完成独立 Holdout v1（16 张，含语文“粟/栗” 3x 微距像素确认）独立核图签字，**16/16 全部 accepted**（分支 `swarm-image-qc-e127f946` @ `40d4ac5`）。至此全 8 科 **56/56 张真实手写视觉测试图（Dev 40 + Holdout 16）全部独立像素级校准放行**。
- **2026-11-28 19:35（Board #33 + Merge `5d9975e`）**：`phys-guard` 对 `fd107a7` 签发 **SIGN-OFF PASS**（Tier 1 全检通过 + Tier 2 真实物理高难涂改小题实网 4/4 Exact Match 100%、Washout FPR 0.00%、跨蜂群边界 100% 干净）。已完成 Wave 1 全量零冲突八爪鱼合流至主干 `feat/multi-subject-pika-architecture` @ `5d9975e`。
- **2026-11-28 19:47（Board #35–#37）**：① `eval-bench` 完成 **Round 1 Dev 40 + Direct16 对照实网评测**（分支 `swarm-eval-bench-32211fa7` @ `1ccba8a`），Exact 82.50% / QWK 0.9629 / Washout FPR 0.00% / 证明短路 0.00%，定位 7 项源码级根因并已驱动 `arch-core` / `pack-humanities` / `pack-lang` 进入 Round 2 修复；② `sample-gen` 完成 **Wave 3 高难对抗扩展集（16 Hard Dev + 8 Hard Holdout v2，累计 45 Rubric v3 + 80 张真实 Codex `gpt-image` 手写答卷图）**（分支 `swarm-sample-gen-bc20b7b3` @ `2b3e24e`）。
- **2026-11-28 19:53（Board #39–#41 + Merge `2989bde`）**：Round 2 全部修复与 Wave 3 24 张核验集零冲突合流至主干 `2989bde`；`phys-guard`（#45）完成扩大真实物理回归（11 份潦草小题 + 6 份生产大题 Q16）并签发 **SIGN-OFF PASS**。
- **2026-11-28 20:14–20:26（Board #46–#51 + Merges `6b0b16d` / `d22e643` / `cbe08c1`）**：① `eval-bench` 完成 Round 2 Dev 56（98.21% EXACT）+ Direct16（93.75% EXACT）；② `pack-humanities` 修复地理风向作图分类（`790a117`）；③ `arch-core` 同步活文档（`docs/architecture-and-invariants.md`、`README.md`）并修复 `scripts/benchmark-nextgen.mjs` ACP 守护退场清理（`7f3eaa5`）；④ `eval-bench` 完成 Round 3 锁定盲测 Holdout 24（**91.67% 22/24 EXACT、MAE 0.167、QWK 0.9666、Washout FPR 0.00%**）、地理作图 2/2 零复核复验及跨模型 GPT-6.2 Sol 泛化实测（`cbe08c1`）。全部成果已合流主干并交 `phys-guard` 执行最终封版验收。
