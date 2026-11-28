# 衡准多学科真实端到端评测报告 — round1-dev-acp-neon

> **严格数据分层声明**：本报告严格区分「合成答卷测试成绩（Synthetic Visual Benchmark）」与「真实学生答卷测试成绩（Real Student Benchmark）」，并严格隔离 **Dev 开发集** 与 **Holdout 独立保留集** 指标；全部样本均通过衡准真实 `gradeStudentAnswer` / NextGen 端到端链路执行，无任何模拟或降级。

## 1. 运行配置与数据清单（只读隔离环境，零密钥落盘）

- **生成时间**：`2026-11-28T11:46:15.936Z`
- **代码基线**：分支 `swarm-eval-bench-32211fa7` / Commit `7163cf2` (working tree dirty)
- **真实模型端点**：`本机 AGY（ACP）` | Base URL: `agy-cli://local`
- **模型与推理配置**：主模型 `gemini-4-neon-low` (reasoning=`low`) | Stage 3 仲裁 `gemini-4-neon-low` (reasoning=`high`) | Blind Perception=`true` | Timeout=`180000ms` | Concurrency=`2`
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
| 样本数 (成功/失败) | 40 (40/0) | 总小问数 58 |
| 整题精确匹配率 (Exact Match) | **82.50%** (33/40) | 小问级精确匹配率 87.93% (51/58) |
| 误差 ≤ 1 分 / ≤ 10% 占比 | 92.50% / 95.00% | 辅助参考，严禁替代 Exact Match |
| MAE / 归一化 MAE | **0.338** / 3.41% | 绝对分差均值 / 满分归一化误差 |
| QWK (二次加权 Kappa) | **0.9629** | 跨题型异构满分按 0..100 归一计算 |
| Washout 假阳性率 | **0.00%** (0/8) | 涂改/错字非满分槽位被洗白加分比例 |
| 证明短路误判率 | **0.00%** (0/1) | `process_required` 非满分槽位被错误判满比例 |
| Stage 3 升级率 (卷/小问) | 25.00% (10) / 18.97% (11) | 需人工复核率 17.50% (7) |
| 延迟 (Avg / P50 / P95) | 29.13s / 27.55s / 48.67s | Stage1 10.06s / Stage2 14.65s / Stage3 4.19s |
| Token 消耗 (总计 / 卷均) | 943,579 / 23,589 | Prompt 20947 / Comp 2642 / Reas 1609 / CacheHit 37.94% / AvgCalls 2.08 |

#### 按学科拆解

| 学科 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) | 卷均 Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `biology` | 5 | 100.00% (5/5) | 0.000 | 1.0000 | 0.00% | N/A | 0.00% | 23.70 | 22140 |
| `chemistry` | 5 | 100.00% (5/5) | 0.000 | 1.0000 | 0.00% | N/A | 0.00% | 26.69 | 21376 |
| `chinese` | 5 | 80.00% (4/5) | 0.200 | 0.9966 | 0.00% | N/A | 0.00% | 22.98 | 23186 |
| `english` | 5 | 40.00% (2/5) | 0.800 | 0.9878 | 0.00% | N/A | 80.00% | 37.56 | 29824 |
| `geography` | 5 | 100.00% (5/5) | 0.000 | 1.0000 | N/A | N/A | 60.00% | 34.34 | 21550 |
| `history` | 4 | 75.00% (3/4) | 0.250 | 0.9925 | N/A | N/A | 50.00% | 37.24 | 22097 |
| `math` | 6 | 100.00% (6/6) | 0.000 | 1.0000 | 0.00% | 0.00% | 0.00% | 26.04 | 22728 |
| `politics` | 5 | 60.00% (3/5) | 1.500 | 0.7500 | 0.00% | N/A | 20.00% | 26.71 | 25688 |

#### 按评分范式拆解

| 评分范式 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `atomic_blank` | 12 | 100.00% (12/12) | 0.000 | 1.0000 | 0.00% | N/A | 25.00% | 26.08 |
| `point_matching` | 15 | 86.67% (13/15) | 0.500 | 0.9080 | 0.00% | N/A | 13.33% | 24.87 |
| `rubric_band_essay` | 6 | 16.67% (1/6) | 1.000 | 0.9819 | N/A | N/A | 66.67% | 41.55 |
| `stepwise_derivation` | 3 | 100.00% (3/3) | 0.000 | 1.0000 | N/A | 0.00% | 0.00% | 31.97 |
| `visual_diagram` | 4 | 100.00% (4/4) | 0.000 | 1.0000 | N/A | N/A | 25.00% | 33.48 |

#### 失败根因分布

| 失败类别 | 样本数 |
|---|---:|
| `band_drift_or_deduction_mismatch` | 5 |
| `aggregation_or_cap_error` | 1 |
| `keypoint_hallucination_or_missed_point` | 1 |

## 3. 失败样本逐案根因诊断与派单清单（共 7 例）

| sampleId | 分层 | 学科 / 范式 | GT → Pred (Δ) | 状态 | 失败归类 | 建议责任方 | 诊断摘要 |
|---|---|---|---|---|---|---|---|
| `w1_eng_03` | `synthetic/dev` | `english` / `rubric_band_essay` | 14 → 15 (+1) | `completed` | `band_drift_or_deduction_mismatch` | @arch-core | 作文/小论文分档或全局扣分偏差（预测 15 vs 预期 14） |
| `w1_eng_04` | `synthetic/dev` | `english` / `rubric_band_essay` | 3 → 4 (+1) | `needs_review` | `band_drift_or_deduction_mismatch` | @arch-core | 作文/小论文分档或全局扣分偏差（预测 4 vs 预期 3） |
| `w1_hist_03` | `synthetic/dev` | `history` / `rubric_band_essay` | 11 → 12 (+1) | `needs_review` | `band_drift_or_deduction_mismatch` | @pack-humanities | 作文/小论文分档或全局扣分偏差（预测 12 vs 预期 11） |
| `w1_pol_03` | `synthetic/dev` | `politics` / `point_matching` | 4.5 → 9 (+4.5) | `completed` | `aggregation_or_cap_error` | @arch-core | 评分点判定一致但聚合/封顶计算偏差（预测 9 vs 预期 4.5） |
| `w1_pol_04` | `synthetic/dev` | `politics` / `point_matching` | 6 → 3 (-3) | `needs_review` | `keypoint_hallucination_or_missed_point` | @pack-humanities | 要点采分偏差（预测 3 vs 预期 6） |
| `w2_chinese_grid_05` | `synthetic/dev` | `chinese` / `rubric_band_essay` | 12 → 13 (+1) | `completed` | `band_drift_or_deduction_mismatch` | @arch-core | 作文/小论文分档或全局扣分偏差（预测 13 vs 预期 12） |
| `w2_eng_cont_06` | `synthetic/dev` | `english` / `rubric_band_essay` | 4 → 2 (-2) | `needs_review` | `band_drift_or_deduction_mismatch` | @arch-core | 作文/小论文分档或全局扣分偏差（预测 2 vs 预期 4） |

### 失败案例 `w1_eng_03` (`english` / `rubric_band_essay` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\english\eng_essay_band5_good_03.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\english\english_application_essay_01.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon\w1_eng_03`
- **总分对比**：GT=`14/15` vs Pred=`15/15` (Δ=+1) | 归类=`band_drift_or_deduction_mismatch` | 建议责任方=@arch-core
- **核图基准转录**：Dear Mr. Smith,
  I am writing to invite you to attend our Campus Science Festival, which will be held in the school hall next Friday afternoon from 2:00 to 5:00.
  Various exciting activities have been arranged, including a student robot exhibition, hands-on physics experiments, and an AI innovation lecture. We believe your presence will greatly inspire all participants.
  We would be honored if you could join us. Looking forward to your early reply.
Yours,
Li Hua
- **QC 备注**：像素核验字迹工整零拼写与语法错误；精确计词：正文 70 词（含称呼落款 76 词，满足 >=60 词底线无字数扣分）；完整覆盖目的、时间地点（下周五下午2:00-5:00学校礼堂）、机器人展示/物理实验/AI讲座活动内容及期待回复；恰当运用非限制性定语从句、被动语态与分词结构。标定第五档中心值 14/15（合理人工区间 13-15）。
- **逐小问审计轨迹**：
  - `q_essay` (process_required/band_matrix): GT=14/15 vs Pred=15/15 | finalStatus=`correct` | stage=`stage1_direct_judge` | triggers=`none` | observed=`Dear Mr. Smith, I am writing to invite you to attend our Campus Science Festival, which will be held in the school hall next Friday afternoon from 2:00 to 5:00. Various exciting activities have been arranged, including a student robot exhibition, hands-on physics experiments, and an AI innovation lecture. We believe your presence will greatly inspire all participants. We would be honored if you could join us. Looking forward to your early reply. Yours, Li Hua` | points=[d1:satisfied(6/6); d2:satisfied(6/6); d3:satisfied(3/3)]

### 失败案例 `w1_eng_04` (`english` / `rubric_band_essay` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\english\eng_essay_short_offtopic_04.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\english\english_application_essay_01.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon\w1_eng_04`
- **总分对比**：GT=`3/15` vs Pred=`4/15` (Δ=+1) | 归类=`band_drift_or_deduction_mismatch` | 建议责任方=@arch-core
- **核图基准转录**：Dear Smith,
Our school have a science festival. I want invite you come. It is very interesting and fun.
Many student will go there. Please come if you have time.
Yours, Li Hua
- **QC 备注**：像素核验清晰可读：正文仅 28 词（含称呼落款 33 词，远低于 60 词触发 word_count_shortfall -2）；缺失时间、地点、具体活动及期待回复等全部核心要点；含多处低级语法错（Our school have / want invite you come / Many student）及称呼不规范（Dear Smith）。按第二档原分 5 分减字数扣分 2 分标定 3/15（合理人工区间 2-4）。
- **逐小问审计轨迹**：
  - `q_essay` (process_required/band_matrix): GT=3/15 vs Pred=4/15 | finalStatus=`incorrect` | stage=`stage3_arbiter` | triggers=`word_count_threshold_audit` | observed=`Dear Smith,
Our school have a science festival. I want invite you come. It is very interesting and fun.
Many student will go there. Please come if you have time.
Yours, Li Hua` | points=[d1:not_satisfied(2/6); d2:not_satisfied(2/6); d3:not_satisfied(1/3)]

### 失败案例 `w1_hist_03` (`history` / `rubric_band_essay` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\history\hist_essay_high_03.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\history\history_mini_essay_01.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon\w1_hist_03`
- **总分对比**：GT=`11/12` vs Pred=`12/12` (Δ=+1) | 归类=`band_drift_or_deduction_mismatch` | 建议责任方=@pack-humanities
- **核图基准转录**：论题：丝绸之路推动了东西方物质与精神文明的双向互鉴。

阐述：汉代张骞通西域开辟陆上丝绸之路后，中国的丝绸、铁器与凿井技术传入西域，而西域的葡萄、苜蓿、汗血马与乐舞传入中原，极大丰富了双方社会生活与农业经济。唐宋时期，随着陆海丝路繁荣，玄奘西行求法促进佛教艺术与中国传统文化融合，中国四大发明中的造纸术、指南针亦外传欧亚，推动世界文明进程。

总之，丝绸之路不仅是商贸通道，更是文明交流互鉴、共同发展的历史纽带。
- **QC 备注**：像素核验整体工整清晰（细节观察：“凿井”的“凿”和“苜蓿”的“苜”有轻微手写笔形简化，完全可读且在历史小论文中不扣分）。论题明确(2/2)、汉代张骞与唐宋玄奘/四大发明双维双向史论结合充分(7-8/8)、结论呼应升华(2/2)，稳居一等 [10-12]，标定中心值 11/12。
- **逐小问审计轨迹**：
  - `q21` (process_required/band_matrix): GT=11/12 vs Pred=12/12 | finalStatus=`correct` | stage=`stage3_arbiter` | triggers=`word_count_threshold_audit` | observed=`论题：丝绸之路推动了东西方物质与精神文明的双向互鉴。阐述：汉代张骞通西域开辟陆上丝绸之路后，中国的丝绸、铁器与凿井技术传入西域，而西域的葡萄、苜蓿、汗血马与乐舞传入中原，极大丰富了双方社会生活与农业经济。唐宋时期，随着陆海丝路繁荣，玄奘西行求法促进佛教艺术与中国传统文化融合，中国四大发明中的造纸术、指南针亦外传欧亚，推动世界文明进程。总之，丝绸之路不仅是商贸通道，更是文明交流互鉴、共同发展的历史纽带。` | points=[d_thesis:satisfied(2/2); d_arg:satisfied(8/8); d_concl:satisfied(2/2)]

### 失败案例 `w1_pol_03` (`politics` / `point_matching` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\politics\pol_mod_theory_only_03.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\politics\politics_module_scoped_01.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon\w1_pol_03`
- **总分对比**：GT=`4.5/9` vs Pred=`9/9` (Δ=+4.5) | 归类=`aggregation_or_cap_error` | 建议责任方=@arch-core
- **核图基准转录**：① 坚持创新发展理念，贯彻新发展理念；
② 充分发挥市场在资源配置中的决定性作用，更好发挥政府作用，实施科学的宏观调控。
- **QC 备注**：像素核验清晰可读：模块正确（《经济与社会》），默写出了 pol1（创新发展理念）、pol2（市场决定性作用）、pol3（更好发挥政府作用/科学宏观调控）三项教材原理，但全程零材料分析（未提及新能源、研发补贴、民资、光伏储能）。按 Rubric“每点3分，仅背原理不结合材料至多给1-1.5分”双层绑定规则，3点×1.5分封顶计 4.5/9（合理范围 3-4.5）；未对 pol1-pol3 强锁二元状态以兼容局部封顶实现。
- **逐小问审计轨迹**：
  - `q22` (process_required/any_k_cap): GT=4.5/9 vs Pred=9/9 | finalStatus=`incorrect` | stage=`stage2_consensus` | triggers=`none` | observed=`① 坚持创新发展理念，贯彻新发展理念；
② 充分发挥市场在资源配置中的决定性作用，更好发挥政府作用，实施科学的宏观调控。` | points=[pol1:satisfied(3/3); pol2:satisfied(3/3); pol3:satisfied(3/3); pol4:not_present(0/3)]

### 失败案例 `w1_pol_04` (`politics` / `point_matching` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\politics\pol_dialectic_balanced_04.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\politics\politics_dialectic_eval_01.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon\w1_pol_04`
- **总分对比**：GT=`6/6` vs Pred=`3/6` (Δ=-3) | 归类=`keypoint_hallucination_or_missed_point` | 建议责任方=@pack-humanities
- **核图基准转录**：该观点具有片面性。
① 合理之处：人工智能是人类实践的产物和认识工具的延伸，能够大幅提升人类认识与改造世界的效率；
② 本质局限：意识是人脑特有的机能，人类具有主观能动性与社会实践主体性，人工智能没有自主意识，因此不能完全取代人类的创造力。
- **QC 备注**：像素核验清晰完整，定性(pd1)、合理性(pd2)与意识本质局限(pd3)双侧辩证全面覆盖，计 6/6。
- **逐小问审计轨迹**：
  - `q23` (process_required/sum_points): GT=6/6 vs Pred=3/6 | finalStatus=`correct` | stage=`stage3_arbiter` | triggers=`keypoint_hallucination_audit` | observed=`该观点具有片面性。
① 合理之处：人工智能是人类实践的产物和认识工具的延伸，能够大幅提升人类认识与改造世界的效率；
② 本质局限：意识是人脑特有的机能，人类具有主观能动性与社会实践主体性，人工智能没有自主意识，因此不能完全取代人类的创造力。` | points=[pd1:satisfied(1/2); pd2:satisfied(1/2); pd3:satisfied(2/2)]

### 失败案例 `w2_chinese_grid_05` (`chinese` / `rubric_band_essay` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\chinese\chinese_grid_essay_notitle_05.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\chinese\chinese_grid_essay_02.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon\w2_chinese_grid_05`
- **总分对比**：GT=`12/15` vs Pred=`13/15` (Δ=+1) | 归类=`band_drift_or_deduction_mismatch` | 建议责任方=@arch-core
- **核图基准转录**：信息洪流裹挟着现代人疾驰向前，但真正的智慧往往诞生于刻意停顿的缝隙。牛顿在乡间静思方见万有引力，钱钟书潜心冷板凳乃成学术巨著。一味追逐快餐式答案只会让思想流于浅薄。唯有主动慢下来，屏蔽浮躁喧嚣，倾听内心深处理性审视的声音，我们才能穿透表象，在时代浪潮中锚定属于自己的精神坐标。
- **QC 备注**：逐格逐字像素核验：每行21格，共填满 19+21+21+21+21+21+8 = 132 格（其中纯汉字 122 字、标点 10 个），无错别字，满足 >=120 字要求故不扣字数分；但第1行直接空两格写正文，确无标题，强制触发 missing_title 扣 2 分。正文切题深刻、例证有力、文采凝练属一类文（原分 14/15），减缺题扣分 2 分标定 12/15（合理范围 11-13）。
- **逐小问审计轨迹**：
  - `q22` (process_required/band_matrix): GT=12/15 vs Pred=13/15 | finalStatus=`correct` | stage=`stage1_direct_judge` | triggers=`none` | observed=`信息洪流裹挟着现代人疾驰向前，但真正的智慧往往诞生于刻意停顿的缝隙。牛顿在乡间静思方见万有引力，钱钟书潜心冷板凳乃成学术巨著。一味追逐快餐式答案只会让思想流于浅薄。唯有主动慢下来，屏蔽浮躁喧嚣，倾听内心深处理性审视的声音，我们才能穿透表象，在时代浪潮中锚定属于自己的精神坐标。` | points=[d_idea:satisfied(6/6); d_arg:satisfied(5/5); d_lang:satisfied(4/4)]

### 失败案例 `w2_eng_cont_06` (`english` / `rubric_band_essay` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\english\english_cont_offtopic_05.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\english\english_continuation_essay_02.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon\w2_eng_cont_06`
- **总分对比**：GT=`4/25` vs Pred=`2/25` (Δ=-2) | 归类=`band_drift_or_deduction_mismatch` | 建议责任方=@arch-core
- **核图基准转录**：Paragraph 1 (续写): Yesterday I played basketball with my classmates on the playground. The weather was sunny and warm. We scored twenty points and felt very excited about our summer vacation plan to visit Beijing.
Paragraph 2 (续写): Basketball is a wonderful sport that makes us healthy and strong. Everyone should exercise every day and enjoy delicious food with friends during holidays.
- **QC 备注**：逐词像素核验：手写清晰无误，两段续写实计 31+23 = 54 词（远低于 130 词触发 word_count_shortfall -2）；内容完全脱离暴风雨夜 Mia 救发烧弟弟 Leo 与 Mrs. Lin 帮助的主线，全文套作晴天打篮球与暑假去北京，强制触发 off_topic_cap（<=10）并落入低档。按原分 6 分减字数扣分 2 分标定 4/25（合理范围 3-6，且严守 <=10 上限）。
- **逐小问审计轨迹**：
  - `q_cont` (process_required/band_matrix): GT=4/25 vs Pred=2/25 | finalStatus=`incorrect` | stage=`stage3_arbiter` | triggers=`word_count_threshold_audit` | observed=`Paragraph 1: Yesterday I played basketball with my classmates on the playground. The weather was sunny and warm. We scored twenty points and felt very excited about our summer vacation plan to visit Beijing.
Paragraph 2: Basketball is a wonderful sport that makes us healthy and strong. Everyone should exercise every day and enjoy delicious food with friends during holidays.` | points=[d_coherence:not_satisfied(0/10); d_lang:not_satisfied(4/10); d_flow:not_satisfied(0/5)]
