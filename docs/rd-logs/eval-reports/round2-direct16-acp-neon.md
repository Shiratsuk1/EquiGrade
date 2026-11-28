# 衡准多学科真实端到端评测报告 — round2-direct16-acp-neon

> **严格数据分层声明**：本报告严格区分「合成答卷测试成绩（Synthetic Visual Benchmark）」与「真实学生答卷测试成绩（Real Student Benchmark）」，并严格隔离 **Dev 开发集** 与 **Holdout 独立保留集** 指标；全部样本均通过衡准真实 `gradeStudentAnswer` / NextGen 端到端链路执行，无任何模拟或降级。

## 1. 运行配置与数据清单（只读隔离环境，零密钥落盘）

- **生成时间**：`2026-11-28T12:12:21.077Z`
- **代码基线**：分支 `swarm-eval-bench-32211fa7` / Commit `2989bde` (working tree dirty)
- **真实模型端点**：`本机 AGY（ACP）` | Base URL: `agy-cli://local`
- **模型与推理配置**：主模型 `gemini-4-neon-low` (reasoning=`low`) | Stage 3 仲裁 `gemini-4-neon-low` (reasoning=`high`) | Blind Perception=`false` | Timeout=`180000ms` | Concurrency=`2`
- **隔离数据目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\.data`

| 清单绝对路径 | 总条目 | `@image-qc` 放行 | 退回跳过 | 未核图跳过 |
|---|---:|---:|---:|---:|
| `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\verified-manifests\wave1_batch_a.verified.json` | 16 | 16 | 0 | 0 |
| `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\verified-manifests\wave1_batch_b.verified.json` | 16 | 16 | 0 | 0 |
| `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\verified-manifests\wave2_diagrams_and_edges.verified.json` | 8 | 8 | 0 | 0 |

## 2. 分层定量总览（Synthetic vs Real / Dev vs Holdout）

### 合成答卷测试成绩（Synthetic Visual Benchmark） — Dev 开发集 (`synthetic_dev`)

| 指标 | 数值 | 说明 |
|---|---:|---|
| 样本数 (成功/失败) | 16 (16/0) | 总小问数 25 |
| 整题精确匹配率 (Exact Match) | **93.75%** (15/16) | 小问级精确匹配率 96.00% (24/25) |
| 误差 ≤ 1 分 / ≤ 10% 占比 | 93.75% / 100.00% | 辅助参考，严禁替代 Exact Match |
| MAE / 归一化 MAE | **0.125** / 0.50% | 绝对分差均值 / 满分归一化误差 |
| QWK (二次加权 Kappa) | **0.9983** | 跨题型异构满分按 0..100 归一计算 |
| Washout 假阳性率 | **0.00%** (0/7) | 涂改/错字非满分槽位被洗白加分比例 |
| 证明短路误判率 | **0.00%** (0/1) | `process_required` 非满分槽位被错误判满比例 |
| Stage 3 升级率 (卷/小问) | 18.75% (3) / 12.00% (3) | 需人工复核率 12.50% (2) |
| 延迟 (Avg / P50 / P95) | 21.11s / 17.93s / 35.41s | Stage1 0.00s / Stage2 18.02s / Stage3 2.88s |
| Token 消耗 (总计 / 卷均) | 126,909 / 7,932 | Prompt 5798 / Comp 2134 / Reas 1250 / CacheHit 63.93% / AvgCalls 1.19 |

#### 按学科拆解

| 学科 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) | 卷均 Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `biology` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | 0.00% | N/A | 0.00% | 15.30 | 5799 |
| `chemistry` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | 0.00% | N/A | 50.00% | 25.92 | 9872 |
| `chinese` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | 0.00% | N/A | 0.00% | 20.50 | 6829 |
| `english` | 2 | 50.00% (1/2) | 1.000 | 0.9571 | 0.00% | N/A | 0.00% | 21.40 | 7119 |
| `geography` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 100.00% | 30.22 | 13436 |
| `history` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 0.00% | 20.98 | 7596 |
| `math` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | 0.00% | 0.00% | 0.00% | 17.39 | 6241 |
| `politics` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 0.00% | 17.17 | 6566 |

#### 按评分范式拆解

| 评分范式 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `atomic_blank` | 6 | 100.00% (6/6) | 0.000 | 1.0000 | 0.00% | N/A | 16.67% | 17.75 |
| `point_matching` | 3 | 100.00% (3/3) | 0.000 | 1.0000 | N/A | N/A | 0.00% | 15.92 |
| `rubric_band_essay` | 3 | 66.67% (2/3) | 0.667 | 0.9915 | N/A | N/A | 0.00% | 26.80 |
| `stepwise_derivation` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | 0.00% | 0.00% | 18.52 |
| `visual_diagram` | 3 | 100.00% (3/3) | 0.000 | 1.0000 | N/A | N/A | 66.67% | 28.19 |

#### 失败根因分布

| 失败类别 | 样本数 |
|---|---:|
| `band_drift_or_deduction_mismatch` | 1 |

## 3. 轮次横向对比（基线 `round1-dev-acp-neon-direct16` → 当前 `round2-direct16-acp-neon`）

| 数据分层 | 指标 | 基线值 | 当前值 | 绝对差值 (Δ) | 相对变化 (%) | 学术显著性分级 |
|---|---|---:|---:|---:|---:|---|
| `synthetic_dev` | 精确匹配率 (%) | 75.000% | 93.750% | +18.750% | +25.00% | 大幅变化 / 显著跨档 |
| `synthetic_dev` | MAE | 0.906 | 0.125 | -0.781 | -86.21% | 大幅变化 / 显著跨档 |
| `synthetic_dev` | QWK | 0.848 | 0.998 | +0.151 | +17.77% | 明显变化 / 较显著差异 |
| `synthetic_dev` | Washout FPR (%) | 0.000% | 0.000% | +0.000% | N/A | N/A |
| `synthetic_dev` | 证明短路误判率 (%) | 0.000% | 0.000% | +0.000% | N/A | N/A |

- **本轮修复样本 (3)**：`w1_hist_03`、`w1_pol_03`、`w2_chinese_grid_05`
- **本轮退化样本 (0)**：无

## 4. 失败样本逐案根因诊断与派单清单（共 1 例）

| sampleId | 分层 | 学科 / 范式 | GT → Pred (Δ) | 状态 | 失败归类 | 建议责任方 | 诊断摘要 |
|---|---|---|---|---|---|---|---|
| `w2_eng_cont_06` | `synthetic/dev` | `english` / `rubric_band_essay` | 4 → 2 (-2) | `completed` | `band_drift_or_deduction_mismatch` | @arch-core | 作文/小论文分档或全局扣分偏差（预测 2 vs 预期 4） |

### 失败案例 `w2_eng_cont_06` (`english` / `rubric_band_essay` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\english\english_cont_offtopic_05.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\english\english_continuation_essay_02.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round2-direct16-acp-neon\w2_eng_cont_06`
- **总分对比**：GT=`4/25` vs Pred=`2/25` (Δ=-2) | 归类=`band_drift_or_deduction_mismatch` | 建议责任方=@arch-core
- **核图基准转录**：Paragraph 1 (续写): Yesterday I played basketball with my classmates on the playground. The weather was sunny and warm. We scored twenty points and felt very excited about our summer vacation plan to visit Beijing.
Paragraph 2 (续写): Basketball is a wonderful sport that makes us healthy and strong. Everyone should exercise every day and enjoy delicious food with friends during holidays.
- **QC 备注**：逐词像素核验：手写清晰无误，两段续写实计 31+23 = 54 词（远低于 130 词触发 word_count_shortfall -2）；内容完全脱离暴风雨夜 Mia 救发烧弟弟 Leo 与 Mrs. Lin 帮助的主线，全文套作晴天打篮球与暑假去北京，强制触发 off_topic_cap（<=10）并落入低档。按原分 6 分减字数扣分 2 分标定 4/25（合理范围 3-6，且严守 <=10 上限）。
- **逐小问审计轨迹**：
  - `q_cont` (process_required/band_matrix): GT=4/25 vs Pred=2/25 | finalStatus=`incorrect` | stage=`stage1_direct_judge` | triggers=`none` | observed=`Paragraph 1: Yesterday I played basketball with my classmates on the playground. The weather was sunny and warm. We scored twenty points and felt very excited about our summer vacation plan to visit Beijing.
Paragraph 2: Basketball is a wonderful sport that makes us healthy and strong. Everyone should exercise every day and enjoy delicious food with friends during holidays.` | points=[d_coherence:not_satisfied(0/10); d_lang:not_satisfied(4/10); d_flow:not_satisfied(0/5)]
