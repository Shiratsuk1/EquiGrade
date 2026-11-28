# 衡准多学科真实端到端评测报告 — round3-geo-diag-recheck

> **严格数据分层声明**：本报告严格区分「合成答卷测试成绩（Synthetic Visual Benchmark）」与「真实学生答卷测试成绩（Real Student Benchmark）」，并严格隔离 **Dev 开发集** 与 **Holdout 独立保留集** 指标；全部样本均通过衡准真实 `gradeStudentAnswer` / NextGen 端到端链路执行，无任何模拟或降级。

## 1. 运行配置与数据清单（只读隔离环境，零密钥落盘）

- **生成时间**：`2026-11-28T12:20:54.316Z`
- **代码基线**：分支 `swarm-eval-bench-32211fa7` / Commit `6b0b16d` (working tree dirty)
- **真实模型端点**：`本机 AGY（ACP）` | Base URL: `agy-cli://local`
- **模型与推理配置**：主模型 `gemini-4-neon-low` (reasoning=`low`) | Stage 3 仲裁 `gemini-4-neon-low` (reasoning=`high`) | Blind Perception=`true` | Timeout=`180000ms` | Concurrency=`2`
- **隔离数据目录**：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\.data`

| 清单绝对路径 | 总条目 | `@image-qc` 放行 | 退回跳过 | 未核图跳过 |
|---|---:|---:|---:|---:|
| `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\verified-manifests\wave2_diagrams_and_edges.verified.json` | 8 | 8 | 0 | 0 |
| `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\worktrees\e09e1eec-1c62-4acb-8e25-5637a808f2a1\swarm-eval-bench-32211fa7\test-fixtures\multi-subject-visual\verified-manifests\wave3_hard_adversarial.verified.json` | 16 | 16 | 0 | 0 |

## 2. 分层定量总览（Synthetic vs Real / Dev vs Holdout）

### 合成答卷测试成绩（Synthetic Visual Benchmark） — Dev 开发集 (`synthetic_dev`)

| 指标 | 数值 | 说明 |
|---|---:|---|
| 样本数 (成功/失败) | 2 (2/0) | 总小问数 2 |
| 整题精确匹配率 (Exact Match) | **100.00%** (2/2) | 小问级精确匹配率 100.00% (2/2) |
| 误差 ≤ 1 分 / ≤ 10% 占比 | 100.00% / 100.00% | 辅助参考，严禁替代 Exact Match |
| MAE / 归一化 MAE | **0.000** / 0.00% | 绝对分差均值 / 满分归一化误差 |
| QWK (二次加权 Kappa) | **1.0000** | 跨题型异构满分按 0..100 归一计算 |
| Washout 假阳性率 | **N/A** (0/0) | 涂改/错字非满分槽位被洗白加分比例 |
| 证明短路误判率 | **N/A** (0/0) | `process_required` 非满分槽位被错误判满比例 |
| Stage 3 升级率 (卷/小问) | 0.00% (0) / 0.00% (0) | 需人工复核率 0.00% (0) |
| 延迟 (Avg / P50 / P95) | 29.65s / 28.79s / 30.51s | Stage1 17.72s / Stage2 11.42s / Stage3 0.00s |
| Token 消耗 (总计 / 卷均) | 22,823 / 11,412 | Prompt 8912 / Comp 2500 / Reas 1583 / CacheHit 66.29% / AvgCalls 2 |

#### 按学科拆解

| 学科 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) | 卷均 Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `geography` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 0.00% | 29.65 | 11412 |

#### 按评分范式拆解

| 评分范式 | 样本数 | 精确匹配率 | MAE | QWK | Washout FPR | 证明短路误判率 | Stage3 升级率 | 卷均耗时(s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `visual_diagram` | 2 | 100.00% (2/2) | 0.000 | 1.0000 | N/A | N/A | 0.00% | 29.65 |

## 3. 失败样本逐案根因诊断与派单清单（共 0 例）

本轮全部样本精确匹配，无失败案例。
