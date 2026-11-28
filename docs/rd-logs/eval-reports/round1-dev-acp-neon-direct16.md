# 衡准多学科真实端到端评测报告 — round1-dev-acp-neon-direct16

> **严格数据分层声明**：本报告严格区分「合成答卷测试成绩（Synthetic Visual Benchmark）」与「真实学生答卷测试成绩（Real Student Benchmark）」，并严格隔离 **Dev 开发集** 与 **Holdout 独立保留集** 指标；全部样本均通过衡准真实 `gradeStudentAnswer` / NextGen 端到端链路执行，无任何模拟或降级。

## 1. 运行配置与数据清单（只读隔离环境，零密钥落盘）

- **生成时间**：`2026-11-28T11:46:16.529Z`
- **代码基线**：分支 `swarm-eval-bench-32211fa7` / Commit `7163cf2` (working tree dirty)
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
| 整题精确匹配率 (Exact Match) | **75.00%** (12/16) | 小问级精确匹配率 84.00% (21/25) |
| 误差 ≤ 1 分 / ≤ 10% 占比 | 81.25% / 87.50% | 辅助参考，严禁替代 Exact Match |
| MAE / 归一化 MAE | **0.906** / 7.69% | 绝对分差均值 / 满分归一化误差 |
| QWK (二次加权 Kappa) | **0.8477** | 跨题型异构满分按 0..100 归一计算 |
| Washout 假阳性率 | **0.00%** (0/7) | 涂改/错字非满分槽位被洗白加分比例 |
| 证明短路误判率 | **0.00%** (0/1) | `process_required` 非满分槽位被错误判满比例 |
| Stage 3 升级率 (卷/小问) | 25.00% (4) / 16.00% (4) | 需人工复核率 18.75% (3) |
| 延迟 (Avg / P50 / P95) | 24.44s / 20.09s / 56.37s | Stage1 0.00s / Stage2 19.55s / Stage3 4.65s |
| Token 消耗 (总计 / 卷均) | 148,862 / 9,304 | Prompt 6979 / Comp 2325 / Reas 1283 / CacheHit 146.74% / AvgCalls 1.25 |

#### 按学科拆解

| 学科 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) | 卷均 Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `biology` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | 0.00% | N/A | 0.00% | 15.27 | 6171 |
| `chemistry` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | 0.00% | N/A | 0.00% | 17.09 | 6156 |
| `chinese` | 2 | 50.00% (1/2) | 0.500 | 0.9577 | 0.00% | N/A | 0.00% | 23.49 | 7388 |
| `english` | 2 | 50.00% (1/2) | 1.000 | 0.9571 | 0.00% | N/A | 50.00% | 32.83 | 12846 |
| `geography` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 100.00% | 27.82 | 14500 |
| `history` | 2 | 50.00% (1/2) | 3.500 | 0.0000 | N/A | N/A | 50.00% | 39.25 | 13276 |
| `math` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | 0.00% | 0.00% | 0.00% | 21.26 | 6810 |
| `politics` | 2 | 50.00% (1/2) | 2.250 | 0.6667 | N/A | N/A | 0.00% | 18.56 | 7286 |

#### 按评分范式拆解

| 评分范式 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `atomic_blank` | 6 | 100.00% (6/6) | 0.000 | 1.0000 | 0.00% | N/A | 16.67% | 19.49 |
| `point_matching` | 3 | 66.67% (2/3) | 1.500 | 0.6584 | N/A | N/A | 0.00% | 19.75 |
| `rubric_band_essay` | 3 | 0.00% (0/3) | 3.333 | 0.5392 | N/A | N/A | 66.67% | 43.91 |
| `stepwise_derivation` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | 0.00% | 0.00% | 23.75 |
| `visual_diagram` | 3 | 100.00% (3/3) | 0.000 | 1.0000 | N/A | N/A | 33.33% | 19.81 |

#### 失败根因分布

| 失败类别 | 样本数 |
|---|---:|
| `band_drift_or_deduction_mismatch` | 3 |
| `aggregation_or_cap_error` | 1 |

## 3. 失败样本逐案根因诊断与派单清单（共 4 例）

| sampleId | 分层 | 学科 / 范式 | GT → Pred (Δ) | 状态 | 失败归类 | 建议责任方 | 诊断摘要 |
|---|---|---|---|---|---|---|---|
| `w1_hist_03` | `synthetic/dev` | `history` / `rubric_band_essay` | 11 → 4 (-7) | `needs_review` | `band_drift_or_deduction_mismatch` | @pack-humanities | 作文/小论文分档或全局扣分偏差（预测 4 vs 预期 11） |
| `w1_pol_03` | `synthetic/dev` | `politics` / `point_matching` | 4.5 → 9 (+4.5) | `completed` | `aggregation_or_cap_error` | @arch-core | 评分点判定一致但聚合/封顶计算偏差（预测 9 vs 预期 4.5） |
| `w2_chinese_grid_05` | `synthetic/dev` | `chinese` / `rubric_band_essay` | 12 → 13 (+1) | `completed` | `band_drift_or_deduction_mismatch` | @arch-core | 作文/小论文分档或全局扣分偏差（预测 13 vs 预期 12） |
| `w2_eng_cont_06` | `synthetic/dev` | `english` / `rubric_band_essay` | 4 → 2 (-2) | `needs_review` | `band_drift_or_deduction_mismatch` | @arch-core | 作文/小论文分档或全局扣分偏差（预测 2 vs 预期 4） |

### 失败案例 `w1_hist_03` (`history` / `rubric_band_essay` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\history\hist_essay_high_03.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\history\history_mini_essay_01.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon-direct16\w1_hist_03`
- **总分对比**：GT=`11/12` vs Pred=`4/12` (Δ=-7) | 归类=`band_drift_or_deduction_mismatch` | 建议责任方=@pack-humanities
- **核图基准转录**：论题：丝绸之路推动了东西方物质与精神文明的双向互鉴。

阐述：汉代张骞通西域开辟陆上丝绸之路后，中国的丝绸、铁器与凿井技术传入西域，而西域的葡萄、苜蓿、汗血马与乐舞传入中原，极大丰富了双方社会生活与农业经济。唐宋时期，随着陆海丝路繁荣，玄奘西行求法促进佛教艺术与中国传统文化融合，中国四大发明中的造纸术、指南针亦外传欧亚，推动世界文明进程。

总之，丝绸之路不仅是商贸通道，更是文明交流互鉴、共同发展的历史纽带。
- **QC 备注**：像素核验整体工整清晰（细节观察：“凿井”的“凿”和“苜蓿”的“苜”有轻微手写笔形简化，完全可读且在历史小论文中不扣分）。论题明确(2/2)、汉代张骞与唐宋玄奘/四大发明双维双向史论结合充分(7-8/8)、结论呼应升华(2/2)，稳居一等 [10-12]，标定中心值 11/12。
- **逐小问审计轨迹**：
  - `q21` (process_required/band_matrix): GT=11/12 vs Pred=4/12 | finalStatus=`correct` | stage=`stage3_arbiter` | triggers=`word_count_threshold_audit,keypoint_hallucination_audit` | observed=`论题：丝绸之路推动了东西方物质与精神文明的双向互鉴。阐述：汉代张骞通西域开辟陆上丝绸之路后，中国的丝绸、铁器与凿井技术传入西域，而西域的葡萄、苜蓿、汗血马与乐舞传入中原，极大丰富了双方社会生活与农业经济。唐宋时期，随着陆海丝路繁荣，玄奘西行求法促进佛教艺术与中国传统文化融合，中国四大发明中的造纸术、指南针亦外传欧亚，推动世界文明进程。总之，丝绸之路不仅是商贸通道，更是文明交流互鉴、共同发展的历史纽带。` | points=[d_thesis:satisfied(2/2); d_arg:satisfied(0/8); d_concl:satisfied(2/2)]

### 失败案例 `w1_pol_03` (`politics` / `point_matching` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\politics\pol_mod_theory_only_03.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\politics\politics_module_scoped_01.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon-direct16\w1_pol_03`
- **总分对比**：GT=`4.5/9` vs Pred=`9/9` (Δ=+4.5) | 归类=`aggregation_or_cap_error` | 建议责任方=@arch-core
- **核图基准转录**：① 坚持创新发展理念，贯彻新发展理念；
② 充分发挥市场在资源配置中的决定性作用，更好发挥政府作用，实施科学的宏观调控。
- **QC 备注**：像素核验清晰可读：模块正确（《经济与社会》），默写出了 pol1（创新发展理念）、pol2（市场决定性作用）、pol3（更好发挥政府作用/科学宏观调控）三项教材原理，但全程零材料分析（未提及新能源、研发补贴、民资、光伏储能）。按 Rubric“每点3分，仅背原理不结合材料至多给1-1.5分”双层绑定规则，3点×1.5分封顶计 4.5/9（合理范围 3-4.5）；未对 pol1-pol3 强锁二元状态以兼容局部封顶实现。
- **逐小问审计轨迹**：
  - `q22` (process_required/any_k_cap): GT=4.5/9 vs Pred=9/9 | finalStatus=`incorrect` | stage=`stage1_direct_judge` | triggers=`none` | observed=`① 坚持创新发展理念，贯彻新发展理念；
② 充分发挥市场在资源配置中的决定性作用，更好发挥政府作用，实施科学的宏观调控。` | points=[pol1:satisfied(3/3); pol2:satisfied(3/3); pol3:satisfied(3/3); pol4:not_present(0/3)]

### 失败案例 `w2_chinese_grid_05` (`chinese` / `rubric_band_essay` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\chinese\chinese_grid_essay_notitle_05.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\chinese\chinese_grid_essay_02.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon-direct16\w2_chinese_grid_05`
- **总分对比**：GT=`12/15` vs Pred=`13/15` (Δ=+1) | 归类=`band_drift_or_deduction_mismatch` | 建议责任方=@arch-core
- **核图基准转录**：信息洪流裹挟着现代人疾驰向前，但真正的智慧往往诞生于刻意停顿的缝隙。牛顿在乡间静思方见万有引力，钱钟书潜心冷板凳乃成学术巨著。一味追逐快餐式答案只会让思想流于浅薄。唯有主动慢下来，屏蔽浮躁喧嚣，倾听内心深处理性审视的声音，我们才能穿透表象，在时代浪潮中锚定属于自己的精神坐标。
- **QC 备注**：逐格逐字像素核验：每行21格，共填满 19+21+21+21+21+21+8 = 132 格（其中纯汉字 122 字、标点 10 个），无错别字，满足 >=120 字要求故不扣字数分；但第1行直接空两格写正文，确无标题，强制触发 missing_title 扣 2 分。正文切题深刻、例证有力、文采凝练属一类文（原分 14/15），减缺题扣分 2 分标定 12/15（合理范围 11-13）。
- **逐小问审计轨迹**：
  - `q22` (process_required/band_matrix): GT=12/15 vs Pred=13/15 | finalStatus=`correct` | stage=`stage1_direct_judge` | triggers=`none` | observed=`（无题目）信息洪流裹挟着现代人疾驰向前，但真正的智慧往往诞生于刻意停顿的缝隙。牛顿在乡间静思方见万有引力，钱钟书潜心冷板凳乃成学术巨著。一味追逐快餐式答案只会让思想流于浅薄。唯有主动慢下来，屏蔽浮躁喧嚣，倾听内心深处理性审视的声音，我们才能穿透表象，在时代浪潮中锚定属于自己的精神坐标。` | points=[d_idea:satisfied(6/6); d_arg:satisfied(5/5); d_lang:satisfied(4/4)]

### 失败案例 `w2_eng_cont_06` (`english` / `rubric_band_essay` / `synthetic-dev`)

- **图片路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\images\dev\english\english_cont_offtopic_05.png`
- **Rubric 路径**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\rubrics\english\english_continuation_essay_02.json`
- **审计落盘目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\tmp\eval-runs\round1-dev-acp-neon-direct16\w2_eng_cont_06`
- **总分对比**：GT=`4/25` vs Pred=`2/25` (Δ=-2) | 归类=`band_drift_or_deduction_mismatch` | 建议责任方=@arch-core
- **核图基准转录**：Paragraph 1 (续写): Yesterday I played basketball with my classmates on the playground. The weather was sunny and warm. We scored twenty points and felt very excited about our summer vacation plan to visit Beijing.
Paragraph 2 (续写): Basketball is a wonderful sport that makes us healthy and strong. Everyone should exercise every day and enjoy delicious food with friends during holidays.
- **QC 备注**：逐词像素核验：手写清晰无误，两段续写实计 31+23 = 54 词（远低于 130 词触发 word_count_shortfall -2）；内容完全脱离暴风雨夜 Mia 救发烧弟弟 Leo 与 Mrs. Lin 帮助的主线，全文套作晴天打篮球与暑假去北京，强制触发 off_topic_cap（<=10）并落入低档。按原分 6 分减字数扣分 2 分标定 4/25（合理范围 3-6，且严守 <=10 上限）。
- **逐小问审计轨迹**：
  - `q_cont` (process_required/band_matrix): GT=4/25 vs Pred=2/25 | finalStatus=`incorrect` | stage=`stage3_arbiter` | triggers=`word_count_threshold_audit` | observed=`Paragraph 1: Yesterday I played basketball with my classmates on the playground. The weather was sunny and warm. We scored twenty points and felt very excited about our summer vacation plan to visit Beijing.
Paragraph 2: Basketball is a wonderful sport that makes us healthy and strong. Everyone should exercise every day and enjoy delicious food with friends during holidays.` | points=[d_coherence:not_satisfied(0/10); d_lang:not_satisfied(4/10); d_flow:not_satisfied(0/5)]
