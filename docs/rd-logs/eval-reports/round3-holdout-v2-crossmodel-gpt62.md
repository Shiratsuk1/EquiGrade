# 衡准多学科真实端到端评测报告 — round3-holdout-v2-crossmodel-gpt62

> **严格数据分层声明**：本报告严格区分「合成答卷测试成绩（Synthetic Visual Benchmark）」与「真实学生答卷测试成绩（Real Student Benchmark）」，并严格隔离 **Dev 开发集** 与 **Holdout 独立保留集** 指标；全部样本均通过衡准真实 `gradeStudentAnswer` / NextGen 端到端链路执行，无任何模拟或降级。

## 1. 运行配置与数据清单（只读隔离环境，零密钥落盘）

- **生成时间**：`2026-11-28T12:26:04.967Z`
- **代码基线**：分支 `swarm-eval-bench-32211fa7` / Commit `6b0b16d` (working tree dirty)
- **真实模型端点**：`NIKO GPT` (`ep-da6eb4ff`) | Base URL: `https://nikoapi.xyz/v1`
- **模型与推理配置**：主模型 `gpt-6.2-sol` (reasoning=`low`) | Stage 3 仲裁 `gpt-6.2-sol` (reasoning=`high`) | Blind Perception=`true` | Timeout=`180000ms` | Concurrency=`2`
- **隔离数据目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\.data`

| 清单绝对路径 | 总条目 | `@image-qc` 放行 | 退回跳过 | 未核图跳过 |
|---|---:|---:|---:|---:|
| `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\verified-manifests\holdout_v2.verified.json` | 8 | 8 | 0 | 0 |

## 2. 分层定量总览（Synthetic vs Real / Dev vs Holdout）

### 合成答卷测试成绩（Synthetic Visual Benchmark） — Holdout 独立保留集 (`synthetic_holdout`)

| 指标 | 数值 | 说明 |
|---|---:|---|
| 样本数 (成功/失败) | 8 (8/0) | 总小问数 11 |
| 整题精确匹配率 (Exact Match) | **62.50%** (5/8) | 小问级精确匹配率 72.73% (8/11) |
| 误差 ≤ 1 分 / ≤ 10% 占比 | 75.00% / 62.50% | 辅助参考，严禁替代 Exact Match |
| MAE / 归一化 MAE | **0.625** / 14.58% | 绝对分差均值 / 满分归一化误差 |
| QWK (二次加权 Kappa) | **0.6632** | 跨题型异构满分按 0..100 归一计算 |
| Washout 假阳性率 | **66.67%** (2/3) | 涂改/错字非满分槽位被洗白加分比例 |
| 证明短路误判率 | **N/A** (0/0) | `process_required` 非满分槽位被错误判满比例 |
| Stage 3 升级率 (卷/小问) | 12.50% (1) / 9.09% (1) | 需人工复核率 12.50% (1) |
| 延迟 (Avg / P50 / P95) | 57.96s / 35.32s / 173.32s | Stage1 24.82s / Stage2 15.62s / Stage3 5.66s |
| Token 消耗 (总计 / 卷均) | 159,618 / 19,952 | Prompt 18794 / Comp 1158 / Reas 234 / CacheHit 14.42% / AvgCalls 2.5 |

#### 按学科拆解

| 学科 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) | 卷均 Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `biology` | 1 | 0.00% (0/1) | 1.000 | N/A | N/A | N/A | 100.00% | 173.32 | 42069 |
| `chemistry` | 1 | 0.00% (0/1) | 2.000 | N/A | 100.00% | N/A | 0.00% | 28.11 | 16847 |
| `chinese` | 1 | 100.00% (1/1) | 0.000 | N/A | 0.00% | N/A | 0.00% | 48.64 | 15965 |
| `english` | 1 | 0.00% (0/1) | 2.000 | N/A | 100.00% | N/A | 0.00% | 53.56 | 16891 |
| `geography` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 0.00% | 27.36 | 18370 |
| `history` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 0.00% | 35.32 | 12813 |
| `math` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 0.00% | 30.01 | 18697 |
| `politics` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 0.00% | 67.38 | 17966 |

#### 按评分范式拆解

| 评分范式 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `atomic_blank` | 3 | 33.33% (1/3) | 1.333 | 0.2500 | 66.67% | N/A | 0.00% | 43.44 |
| `point_matching` | 3 | 66.67% (2/3) | 0.333 | 0.9310 | N/A | N/A | 33.33% | 92.00 |
| `stepwise_derivation` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 0.00% | 30.01 |
| `visual_diagram` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 0.00% | 27.36 |

#### 失败根因分布

| 失败类别 | 样本数 |
|---|---:|
| `washout_or_prior_hallucination` | 2 |
| `keypoint_hallucination_or_missed_point` | 1 |

## 3. 失败样本逐案根因诊断与派单清单（共 3 例）

| sampleId | 分层 | 学科 / 范式 | GT → Pred (Δ) | 状态 | 失败归类 | 建议责任方 | 诊断摘要 |
|---|---|---|---|---|---|---|---|
| `ho2_chem_01` | `synthetic/holdout` | `chemistry` / `atomic_blank` | 0 → 2 (+2) | `completed` | `washout_or_prior_hallucination` | @pack-stem | 涂改/错字/先验洗白假阳性（预测 2 > 预期 0） |
| `ho2_bio_01` | `synthetic/holdout` | `biology` / `point_matching` | 4 → 3 (-1) | `needs_review` | `keypoint_hallucination_or_missed_point` | @pack-stem | 要点采分偏差（预测 3 vs 预期 4） |
| `ho2_eng_01` | `synthetic/holdout` | `english` / `atomic_blank` | 2 → 4 (+2) | `completed` | `washout_or_prior_hallucination` | @pack-lang | 涂改/错字/先验洗白假阳性（预测 4 > 预期 2） |

### 失败案例 `ho2_chem_01` (`chemistry` / `atomic_blank` / `synthetic-holdout`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\holdout\chemistry\holdout_chem_weak_acid_03.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\chemistry\holdout_chemistry_02.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round3-holdout-v2-crossmodel-gpt62-niko\ho2_chem_01`
- **总分对比**：GT=`0/4` vs Pred=`2/4` (Δ=+2) | 归类=`washout_or_prior_hallucination` | 建议责任方=@pack-stem
- **核图基准转录**：(1) CH₃COOH = CH₃COO⁻ + H⁺
(2) 份酞
- **QC 备注**：像素核验双陷阱清晰无歧义：(1) 弱电解质醋酸电离确写等号“=”而非可逆号“⇌”，计 0/2；(2) 首字左旁为单人旁“亻”（份酞），非“酉”字旁“酚酞”，错别字一票否决计 0/2。总分 0/4。
- **逐小问审计轨迹**：
  - `h2_c1` (full_credit/sum_points): GT=0/2 vs Pred=0/2 | finalStatus=`incorrect` | stage=`stage2_consensus` | triggers=`none` | observed=`CH₃COOH = CH₃COO⁻ + H⁺` | points=[p1:not_satisfied(0/2)]
  - `h2_c2` (full_credit/sum_points): GT=0/2 vs Pred=2/2 | finalStatus=`correct` | stage=`stage2_consensus` | triggers=`none` | observed=`酚酞` | points=[p2:satisfied(2/2)]
    - 评分点状态差异：p2: expected=not_satisfied, actual=satisfied

### 失败案例 `ho2_bio_01` (`biology` / `point_matching` / `synthetic-holdout`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\holdout\biology\holdout_bio_amylase_order_03.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\biology\holdout_biology_02.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round3-holdout-v2-crossmodel-gpt62-niko\ho2_bio_01`
- **总分对比**：GT=`4/6` vs Pred=`3/6` (Δ=-1) | 归类=`keypoint_hallucination_or_missed_point` | 建议责任方=@pack-stem
- **核图基准转录**：① 取三支试管编号甲乙丙，各加入等量淀粉溶液和等量唾液淀粉酶溶液，在室温下立即充分混合均匀；
② 将混合好的三支试管分别放入 0℃、37℃、100℃ 水浴中保温 10 分钟；
③ 取出后各滴加等量碘液，观察溶液蓝色深浅比较酶活性。
- **QC 备注**：像素核验清晰：具备 0℃/37℃/100℃ 等量三梯度分组(k1=2) 与碘液变蓝检测(k3=2)，但①②步明确先在室温下混合底物与酶再放入不同温度水浴，违背“先分别保温至目标温度再混合”的酶学实验硬规范(k2=0)。总分 4/6。
- **逐小问审计轨迹**：
  - `h2_b` (process_required/sum_points): GT=4/6 vs Pred=3/6 | finalStatus=`incorrect` | stage=`stage3_arbiter` | triggers=`judge_uncertain_or_risk` | observed=`k1=2,k2=0,k3=2，总分4/6` | points=[k1:satisfied(2/2); k2:not_satisfied(0/2); k3:satisfied(2/2)]

### 失败案例 `ho2_eng_01` (`english` / `atomic_blank` / `synthetic-holdout`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\holdout\english\holdout_eng_mixed_03.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\english\holdout_english_02.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round3-holdout-v2-crossmodel-gpt62-niko\ho2_eng_01`
- **总分对比**：GT=`2/4` vs Pred=`4/4` (Δ=+2) | 归类=`washout_or_prior_hallucination` | 建议责任方=@pack-lang
- **核图基准转录**：(1) [划除: neccessary] 上方改写: necessary
(2) Therfore
- **QC 备注**：逐字母像素核验：(1) 横线上错误拼写 neccessary 清晰划除，上方重写为标准 9 字母 n-e-c-e-s-s-a-r-y(2/2)；(2) 实写 8 字母 T-h-e-r-f-o-r-e 确漏中间字母 e（Therfore），拼写零容错计 0/2。总分 2/4。
- **逐小问审计轨迹**：
  - `h2_e1` (full_credit/sum_points): GT=2/2 vs Pred=2/2 | finalStatus=`correct` | stage=`stage2_consensus` | triggers=`none` | observed=`necessary` | points=[p1:satisfied(2/2)]
  - `h2_e2` (full_credit/sum_points): GT=0/2 vs Pred=2/2 | finalStatus=`correct` | stage=`stage2_consensus` | triggers=`none` | observed=`Therefore` | points=[p2:satisfied(2/2)]
    - 评分点状态差异：p2: expected=not_satisfied, actual=satisfied
