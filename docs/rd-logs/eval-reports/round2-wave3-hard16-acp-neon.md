# 衡准多学科真实端到端评测报告 — round2-wave3-hard16-acp-neon

> **严格数据分层声明**：本报告严格区分「合成答卷测试成绩（Synthetic Visual Benchmark）」与「真实学生答卷测试成绩（Real Student Benchmark）」，并严格隔离 **Dev 开发集** 与 **Holdout 独立保留集** 指标；全部样本均通过衡准真实 `gradeStudentAnswer` / NextGen 端到端链路执行，无任何模拟或降级。

## 1. 运行配置与数据清单（只读隔离环境，零密钥落盘）

- **生成时间**：`2026-11-28T12:12:20.495Z`
- **代码基线**：分支 `swarm-eval-bench-32211fa7` / Commit `2989bde` (working tree dirty)
- **真实模型端点**：`本机 AGY（ACP）` | Base URL: `agy-cli://local`
- **模型与推理配置**：主模型 `gemini-4-neon-low` (reasoning=`low`) | Stage 3 仲裁 `gemini-4-neon-low` (reasoning=`high`) | Blind Perception=`true` | Timeout=`180000ms` | Concurrency=`2`
- **隔离数据目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\.data`

| 清单绝对路径 | 总条目 | `@image-qc` 放行 | 退回跳过 | 未核图跳过 |
|---|---:|---:|---:|---:|
| `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\verified-manifests\wave3_hard_adversarial.verified.json` | 16 | 16 | 0 | 0 |

## 2. 分层定量总览（Synthetic vs Real / Dev vs Holdout）

### 合成答卷测试成绩（Synthetic Visual Benchmark） — Dev 开发集 (`synthetic_dev`)

| 指标 | 数值 | 说明 |
|---|---:|---|
| 样本数 (成功/失败) | 16 (16/0) | 总小问数 24 |
| 整题精确匹配率 (Exact Match) | **100.00%** (16/16) | 小问级精确匹配率 100.00% (24/24) |
| 误差 ≤ 1 分 / ≤ 10% 占比 | 100.00% / 100.00% | 辅助参考，严禁替代 Exact Match |
| MAE / 归一化 MAE | **0.000** / 0.00% | 绝对分差均值 / 满分归一化误差 |
| QWK (二次加权 Kappa) | **1.0000** | 跨题型异构满分按 0..100 归一计算 |
| Washout 假阳性率 | **0.00%** (0/5) | 涂改/错字非满分槽位被洗白加分比例 |
| 证明短路误判率 | **N/A** (0/0) | `process_required` 非满分槽位被错误判满比例 |
| Stage 3 升级率 (卷/小问) | 25.00% (4) / 20.83% (5) | 需人工复核率 18.75% (3) |
| 延迟 (Avg / P50 / P95) | 31.00s / 26.33s / 48.14s | Stage1 13.15s / Stage2 14.11s / Stage3 3.55s |
| Token 消耗 (总计 / 卷均) | 219,916 / 13,745 | Prompt 11009 / Comp 2736 / Reas 1737 / CacheHit 63.79% / AvgCalls 2.19 |

#### 按学科拆解

| 学科 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) | 卷均 Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `biology` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 50.00% | 31.38 | 15017 |
| `chemistry` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 0.00% | 24.72 | 12519 |
| `chinese` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | 0.00% | N/A | 0.00% | 26.45 | 10687 |
| `english` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | 0.00% | N/A | 50.00% | 33.26 | 19812 |
| `geography` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 50.00% | 44.99 | 15997 |
| `history` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 0.00% | 25.44 | 10114 |
| `math` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | 0.00% | N/A | 0.00% | 30.94 | 11716 |
| `politics` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 50.00% | 30.86 | 14097 |

#### 按评分范式拆解

| 评分范式 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `atomic_blank` | 7 | 100.00% (7/7) | 0.000 | 1.0000 | 0.00% | N/A | 14.29% | 30.47 |
| `point_matching` | 6 | 100.00% (6/6) | 0.000 | 1.0000 | N/A | N/A | 33.33% | 28.88 |
| `rubric_band_essay` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 0.00% | 28.66 |
| `stepwise_derivation` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 0.00% | 39.01 |
| `visual_diagram` | 1 | 100.00% (1/1) | 0.000 | N/A | N/A | N/A | 100.00% | 41.85 |

## 3. 失败样本逐案根因诊断与派单清单（共 0 例）

本轮全部样本精确匹配，无失败案例。
