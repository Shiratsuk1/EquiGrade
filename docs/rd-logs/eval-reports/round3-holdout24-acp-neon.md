# 衡准多学科真实端到端评测报告 — round3-holdout24-acp-neon

> **严格数据分层声明**：本报告严格区分「合成答卷测试成绩（Synthetic Visual Benchmark）」与「真实学生答卷测试成绩（Real Student Benchmark）」，并严格隔离 **Dev 开发集** 与 **Holdout 独立保留集** 指标；全部样本均通过衡准真实 `gradeStudentAnswer` / NextGen 端到端链路执行，无任何模拟或降级。

## 1. 运行配置与数据清单（只读隔离环境，零密钥落盘）

- **生成时间**：`2026-11-28T12:20:23.097Z`
- **代码基线**：分支 `swarm-eval-bench-32211fa7` / Commit `6b0b16d`
- **真实模型端点**：`本机 AGY（ACP）` | Base URL: `agy-cli://local`
- **模型与推理配置**：主模型 `gemini-4-neon-low` (reasoning=`low`) | Stage 3 仲裁 `gemini-4-neon-low` (reasoning=`high`) | Blind Perception=`true` | Timeout=`180000ms` | Concurrency=`2`
- **隔离数据目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\.data`

| 清单绝对路径 | 总条目 | `@image-qc` 放行 | 退回跳过 | 未核图跳过 |
|---|---:|---:|---:|---:|
| `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\verified-manifests\holdout_v1.verified.json` | 16 | 16 | 0 | 0 |
| `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\verified-manifests\holdout_v2.verified.json` | 8 | 8 | 0 | 0 |

## 2. 分层定量总览（Synthetic vs Real / Dev vs Holdout）

### 合成答卷测试成绩（Synthetic Visual Benchmark） — Holdout 独立保留集 (`synthetic_holdout`)

| 指标 | 数值 | 说明 |
|---|---:|---|
| 样本数 (成功/失败) | 24 (24/0) | 总小问数 37 |
| 整题精确匹配率 (Exact Match) | **91.67%** (22/24) | 小问级精确匹配率 94.59% (35/37) |
| 误差 ≤ 1 分 / ≤ 10% 占比 | 95.83% / 91.67% | 辅助参考，严禁替代 Exact Match |
| MAE / 归一化 MAE | **0.167** / 2.78% | 绝对分差均值 / 满分归一化误差 |
| QWK (二次加权 Kappa) | **0.9666** | 跨题型异构满分按 0..100 归一计算 |
| Washout 假阳性率 | **0.00%** (0/9) | 涂改/错字非满分槽位被洗白加分比例 |
| 证明短路误判率 | **N/A** (0/0) | `process_required` 非满分槽位被错误判满比例 |
| Stage 3 升级率 (卷/小问) | 8.33% (2) / 5.41% (2) | 需人工复核率 8.33% (2) |
| 延迟 (Avg / P50 / P95) | 24.62s / 22.47s / 36.62s | Stage1 10.93s / Stage2 12.09s / Stage3 1.20s |
| Token 消耗 (总计 / 卷均) | 299,493 / 12,479 | Prompt 10361 / Comp 2118 / Reas 1374 / CacheHit 63.30% / AvgCalls 2.08 |

#### 按学科拆解

| 学科 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) | 卷均 Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `biology` | 3 | 66.67% (2/3) | 0.333 | 0.9719 | 0.00% | N/A | 33.33% | 25.65 | 14057 |
| `chemistry` | 3 | 100.00% (3/3) | 0.000 | 1.0000 | 0.00% | N/A | 0.00% | 23.39 | 11744 |
| `chinese` | 3 | 100.00% (3/3) | 0.000 | 1.0000 | 0.00% | N/A | 33.33% | 29.03 | 14768 |
| `english` | 3 | 100.00% (3/3) | 0.000 | 1.0000 | 0.00% | N/A | 0.00% | 22.74 | 13645 |
| `geography` | 3 | 100.00% (3/3) | 0.000 | 1.0000 | N/A | N/A | 0.00% | 23.92 | 10687 |
| `history` | 3 | 100.00% (3/3) | 0.000 | 1.0000 | N/A | N/A | 0.00% | 24.80 | 13766 |
| `math` | 3 | 100.00% (3/3) | 0.000 | 1.0000 | N/A | N/A | 0.00% | 23.68 | 10499 |
| `politics` | 3 | 66.67% (2/3) | 1.000 | 0.6667 | N/A | N/A | 0.00% | 23.77 | 10664 |

#### 按评分范式拆解

| 评分范式 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `atomic_blank` | 13 | 100.00% (13/13) | 0.000 | 1.0000 | 0.00% | N/A | 7.69% | 23.54 |
| `point_matching` | 9 | 77.78% (7/9) | 0.444 | 0.9130 | N/A | N/A | 11.11% | 25.00 |
| `stepwise_derivation` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 0.00% | 30.85 |
| `visual_diagram` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 0.00% | 29.11 |

#### 失败根因分布

| 失败类别 | 样本数 |
|---|---:|
| `aggregation_or_cap_error` | 1 |
| `keypoint_hallucination_or_missed_point` | 1 |

## 3. 失败样本逐案根因诊断与派单清单（共 2 例）

| sampleId | 分层 | 学科 / 范式 | GT → Pred (Δ) | 状态 | 失败归类 | 建议责任方 | 诊断摘要 |
|---|---|---|---|---|---|---|---|
| `ho_pol_01` | `synthetic/holdout` | `politics` / `point_matching` | 6 → 3 (-3) | `needs_review` | `aggregation_or_cap_error` | @arch-core | 评分点判定一致但聚合/封顶计算偏差（预测 3 vs 预期 6） |
| `ho2_bio_01` | `synthetic/holdout` | `biology` / `point_matching` | 4 → 3 (-1) | `needs_review` | `keypoint_hallucination_or_missed_point` | @pack-stem | 要点采分偏差（预测 3 vs 预期 4） |

### 失败案例 `ho_pol_01` (`politics` / `point_matching` / `synthetic-holdout`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\holdout\politics\holdout_pol_correct_01.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\politics\holdout_politics_01.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round3-holdout24-acp-neon\ho_pol_01`
- **总分对比**：GT=`6/6` vs Pred=`3/6` (Δ=-3) | 归类=`aggregation_or_cap_error` | 建议责任方=@arch-core
- **核图基准转录**：① 推进科学立法、民主立法，人大通过立法听证会广泛凝聚社会共识，提高地方环保条例质量；
② 建设公开公正的法治政府，通过环保审批政务公开规范权力运行，保障公民知情权与监督权。
- **QC 备注**：像素核验清晰完整，严格落在《政治与法治》模块内，①命中 k1（科学民主立法+听证会）、②命中 k2（公开公正法治政府+环保审批公开，兼含公民知情权与监督权），any_k_cap K=2 计满分 6/6。
- **逐小问审计轨迹**：
  - `h7` (process_required/any_k_cap): GT=6/6 vs Pred=3/6 | finalStatus=`correct` | stage=`stage2_consensus` | triggers=`none` | observed=`①推进科学立法、民主立法，人大通过立法听证会广泛凝聚社会共识，提高地方环保条例质量；
②建设公开公正的法治政府，通过环保审批政务公开规范权力运行，保障公民知情权与监督权。` | points=[k1:satisfied(1.5/3); k2:satisfied(1.5/3); k3:satisfied(1.5/3)]

### 失败案例 `ho2_bio_01` (`biology` / `point_matching` / `synthetic-holdout`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\holdout\biology\holdout_bio_amylase_order_03.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\biology\holdout_biology_02.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round3-holdout24-acp-neon\ho2_bio_01`
- **总分对比**：GT=`4/6` vs Pred=`3/6` (Δ=-1) | 归类=`keypoint_hallucination_or_missed_point` | 建议责任方=@pack-stem
- **核图基准转录**：① 取三支试管编号甲乙丙，各加入等量淀粉溶液和等量唾液淀粉酶溶液，在室温下立即充分混合均匀；
② 将混合好的三支试管分别放入 0℃、37℃、100℃ 水浴中保温 10 分钟；
③ 取出后各滴加等量碘液，观察溶液蓝色深浅比较酶活性。
- **QC 备注**：像素核验清晰：具备 0℃/37℃/100℃ 等量三梯度分组(k1=2) 与碘液变蓝检测(k3=2)，但①②步明确先在室温下混合底物与酶再放入不同温度水浴，违背“先分别保温至目标温度再混合”的酶学实验硬规范(k2=0)。总分 4/6。
- **逐小问审计轨迹**：
  - `h2_b` (process_required/sum_points): GT=4/6 vs Pred=3/6 | finalStatus=`incorrect` | stage=`stage3_arbiter` | triggers=`judge_uncertain_or_risk` | observed=`①取三支试管编号甲乙丙，各加入等量淀粉溶液和等量唾液淀粉酶溶液，在室温下立即充分混合均匀；②将混合好的三支试管分别放入0℃、37℃、100℃水浴中保温10分钟；③取出后各滴加等量碘液，观察溶液蓝色深浅比较酶活性。` | points=[k1:satisfied(2/2); k2:not_satisfied(0/2); k3:satisfied(2/2)]
