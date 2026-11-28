# 衡准 · EquiGrade

> 本地单机 AI 手写答卷全自动批改与教研学情工作台 —— NextGen 零先验墨迹分层引擎 · 稳定分阶段 / 小题双路 / Responses Agent 链路 · 多学科底座 · 独立商用合规模式 · 批量切题脱敏 · 学情诊断与报告导出

![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-43-47848F?logo=electron&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![Vitest](https://img.shields.io/badge/Tests-Vitest%203.2-22c55e)
![Platform](https://img.shields.io/badge/Platform-Windows-0078D6?logo=windows&logoColor=white)
![CI](https://github.com/Shiratsuk1/EquiGrade/actions/workflows/ci.yml/badge.svg)

一个以高中物理为默认标杆、内置 9 学科扩展底座的**本地单机**手写答卷全自动批改与教研分析工作台（Windows 优先）。系统集成多模态视觉大模型、本地权威计分引擎、Word/PDF 整卷解析与批切脱敏、批后学情洞察与诊断报告导出，并提供**完整内嵌网阅模式（智学网 / 睿芽云）**与**独立商用合规模式（零第三方网页注入，教师本地终审放行）**两种运行形态。

---

## ✨ 核心特性

### 1. 四套批改链路（覆盖大题与小题）
- **NextGen 零先验墨迹分层统一引擎（`nextgen_v2`，可选启用）**：
  - 统一覆盖大题与小题：Stage 1 零先验盲读物理隔离参考答案并逐区识别五层空间墨迹（纯白卷单轮 0 分早停）→ 本地生成整页锚点 + 小问超清双视野切片 → Stage 2 教师模型独立判分 → Stage 3 仅在教师模型判为不确定、报告卷面/切图风险或存在不可读过程采分点时触发扩视野复查；支持一轮直评切换。
- **稳定分阶段大题链路（默认 `staged`）**：
  - **默认免 OCR 定位**：支持 **`model_native`（默认）**（多模态大模型原生版面分块，无需外部 PaddleOCR 与 Token）与 `paddleocr`（可选）切换。
  - **首轮快通与按需局部复核**：全小问首轮正确直通满分；存在错误、疑似作答或图像不可用时，提取局部高清切图并行进入视觉复核与过程评分点审验。
- **小题纯多模态切片与正交双路核验链路**：
  - 全免 PaddleOCR：全景初检定位各空（空卷 0 分 / 全对满分快通）→ Sharp 靶向高清切片 → **盲审 A（纯转录）+ 挑刺 B（查漏）**正交并发核验 → 分歧、存疑或切片截断时调起深度终审 C（High Reasoning Effort）多视角仲裁。
- **Responses Agent 大题链路（手动启用）**：
  - 仅用于大题且完全免 OCR，通过 `POST {baseUrl}/responses`（固定 `store: false`）由单一主 Agent 按需调用只读局部放大工具完成结构化判定。

### 2. 多学科底座、整卷批量导入与批切脱敏
- **多学科模块化 Pika 架构与全套可视化适配（`shared/subjectPacks/`、`shared/multiSubjectHelpers.ts`、`server/nextgenGrading/verifiers/`、`src/MultiSubjectComponents.tsx`）**：以高中物理为默认黄金标杆（100% 向后兼容），内置数学、化学、生物、语文、英语、历史、政治、地理全部 9 学科独立 Pika 知识包与 8 科可插拔确定性校验器插件；支持 5 种评分范式（精准填空 / 分步推导 / 踩点给分 / 看图作图 / 分档作文）、4 种计分聚合（`sum_points` / `any_k_cap` 任答 K 点封顶 / `best_of_paths` 多解法择优 / `band_matrix` 分档矩阵与全局确定性扣分）、方格纸/四线三格视觉预处理与化学 `mhchem` 渲染；桌面端全面贯通模板库按学科筛选、建标/编辑页学科与评分方式联动（含自动识别与按需答题纸样式）、整卷导入按科与单题覆写、分档矩阵表与批改详情全范式展示（明暗液态玻璃一致）。
- **Word 公式还原与整卷按题号批量导入**：纯 TypeScript 解析 `.docx` 内嵌图片、OOXML OMML 公式与 MathType MTEF v5 二进制公式（`Equation.DSMT4`）为标准 LaTeX；支持按自然语言题号（如 `9-11、16`）自动拆分题干/参考答案/浮动配图并批量生成评分标准模板，同时支持系统剪贴板直接粘贴本地图片与文档。
- **批量 PDF/图像切题与本地加密脱敏（`/api/batch-slicing/*`）**：支持多页扫描 PDF/图片按框切题或页码映射切分、页眉与指定区域打码、AES-256-GCM 本地加密 PII 映射库以及匿名批改结果安全回填。

### 3. 批后深度学情诊断（Deep Diagnosis V3）、动态物理图、流式遥测与报告导出
- **教师备课级深度学情工作台（`/analytics`，`EquiGrade Deep Diagnosis V3`）**：融合确定性统计图谱（同分异因拆群、双侧 Fisher 精确检验、小样本/噪声诚实弃权边界）、主动反例证伪审计与跨卷零自配对并排对比投屏，穿透平均分揭示“同分不同错因”、表面失误 vs 深层心智模型与跨问真传导链，生成前 5 分钟破局切入点与换参分层变式微练；同时支持平行班批次切片实时子集投影，并内置 5 套参数化高中物理动态图模板库（传送带、平抛/斜抛、磁场偏转、弹簧滑块耦合、电磁导轨感应，按学科安全门控自动匹配）。
- **商业交付报告导出（`/api/templates/:id/reports/*`）**：支持一键生成与导出注入 V3 深层错因机理与分层微练的**逐生原图红框诊断单**、零 PII 匿名**班级错题对比投屏包**以及离线 HTML/Markdown/A4 PDF 讲义（`/analytics-print/:templateId/:mode`，学生微练单自动剥离答案与解析）。
- **实时流式遥测与统一品牌视觉体系**：通过 `GET /api/logs/stream` SSE 推送内存态模型流式进度，联动 `/ambient` 零空转实时监控视图与 `/logs` 观测台；统一 EquiGrade 品牌标识与插画资产体系（`public/brand/*`、`src/assets/illustrations/*`、`scripts/generate-brand-assets.mjs`），贯穿桌面端、Windows 安装器与报告封面。

### 4. 双运行模式、本地计分权威与防事故门禁
- **双运行模式（`shared/productMode.ts`）**：
  - `full_internal`（默认）：内嵌智学网与睿芽云阅卷页，支持防串题门禁（`verifyQuestionAlignment`）、防串卷三重门禁（`pageKey` / `pageToken` / `imageHash`）、MutationObserver 低延迟提交回读、先试批改 5 份与异常队列闭环。
  - `standalone_commercial`（独立商用合规模式，支持环境变量锁定）：物理隔离第三方网阅连接器、DOM 注入、自动填分与自动点击提交，定位为「AI 证据级预判分 · 教师终审放行」。
- **100% 后端计分权威与全自动自主裁决**：常规阅卷尺度由引擎结合学科语境与锁定评分标准自主裁决；最终总分始终由 `gradingEngine.ts` 权威重算（默认物理与 `full_credit` 题型支持终值正确满分，证明/采点/作图/作文按 `process_required`、`any_k_cap`、`best_of_paths`、`band_matrix` 与全局扣分/封顶规则确定性结算），历史记录不可变（版本链追加）。

---

## 🧰 技术栈

| 模块 | 技术与版本 | 说明 |
|---|---|---|
| **桌面客户端** | Electron 43 · React 19 · Vite 7 | 桌面外壳、嵌入式阅卷视图 / 商用合规台、学情 PDF 导出、实时流式遥测监控 |
| **本地服务** | Express 5 · Node.js 24 (`node:sqlite`) · TypeScript 5.8 (strict) | 批改编排、文档/公式解析、批切脱敏、SQLite WAL 冷热拆表历史账本（原地只读保留旧分片备份与双路径自愈）、AES-256-GCM 加密 |
| **图像与多模态** | Sharp 0.35 · WebP q90 · JSZip | 双视野拼图与靶向高清切片、PDF/图像批切打码、Word OOXML/OLE2 解析 |
| **安全与防御** | zod 4 · timingSafeEqual · 三端合规守卫 | 严格 `json_schema` 校验、API Token 防时序攻击、凭据/Base64 脱敏、PII 防泄露 |
| **排版与测试** | KaTeX（含 mhchem）· Vitest 3.2 | 物理/化学/数学公式渲染、单元与端到端回归测试、后台无感 Electron UI 巡检 |

---

## 🚀 快速开始

### 1. 环境准备
- 操作系统：Windows 10 / 11（x64）
- 运行时：Node.js 20+（推荐 Node.js 22+）

### 2. 本地安装与开发

**Agent 后台界面调试入口**：`npm run ui:inspect -- start` → `npm run ui:inspect -- scan --scroll` → `npm run ui:inspect -- stop`。真实 Electron 隐藏运行，支持截图、切页、布局查询和独立数据快照，不占用前台键鼠。完整用法见 [后台前端检查文档](docs/background-ui-inspection.md)。

```powershell
# 1. 安装依赖
npm install

# 2. 启动桌面端调试环境（自动构建 preload 并拉起 Electron 工作台）
npm run electron:dev

# 3. 运行全量测试回归套件
npm test

# 4. 生产构建与冒烟验证
npm run build
npm run build:server
npm run build:electron
npm run test:smoke
```

### 3. 构建 Windows 安装包
```powershell
npm run package:win
```
构建产物输出于 `release/` 目录，生成 `衡准自动改卷工作台-x.x.x-Windows-x64-Setup.exe` 安装文件。

---

## ⚙️ 模型配置与约定

1. **多渠道接口协议与凭据中心（`ModelCredentialsHub`）**：
   - 支持 OpenAI 兼容 `POST {baseUrl}/chat/completions`（Base URL 需带 `/v1`）、Responses API `POST {baseUrl}/responses`（固定 `store: false`），以及本地 **AGY ACP 通道（`agy-cli://local` / `agy-cli://acp`）**（独立 `~/.hengzhun-agy` profile 隔离、自动剥离宿主 SSH/文件存储冲突环境变量、多槽位预热会话池、崩溃自动拉起与健康端点 `/api/health/agy-acp`）。
   - 支持不限数量的命名渠道池（`customEndpoints`），按批改步骤路由灵活混搭不同服务商与推理强度。
2. **结构化输出约束**：
   - 所有模型调用强制启用严格服务端 `json_schema` 模式，禁止降级到宽松 JSON；`finish_reason=length` 或 `incomplete/failed` 整次作废。
   - 数理化等学科公式要求模型直接输出标准 LaTeX，反斜杠由系统在 `JSON.parse` 前自动转义修复。
3. **默认免 OCR 极简部署**：
   - 小题链路默认完全免 PaddleOCR；大题稳定分阶段链路现已默认采用 `model_native` 原生视觉分块，仅凭单一多模态模型配置即可全功能运行。

---

## 🧪 本地模拟与演练

系统内置与真实阅卷平台结构一致的本地演练入口，无需外网即可验证流水线：
- `/zhixue-mock`：智学网适配器仿真测试页，复刻保存前禁用“下一份”、小问评分框、存疑打“优”勾选与批量翻页控制。
- `/mock-grading`：通用阅卷适配器测试页，支持导入自定义 JSON 测试试卷。

---

## 🔐 隐私与安全承诺

- **本地单机与加密存储**：API 密钥与批切学生 PII 映射表均经 AES-256-GCM 算法加密仅存放于本机 `.data/` 目录（含配置原子备份与坏档隔离恢复）；学生答卷、批改历史与日志绝不上传任何未授权第三方平台。
- **敏感数据脱敏**：系统日志严格过滤 API Key、Token 以及答卷原始 Base64 数据，仅保留 SHA-256 哈希与调试摘要信息。
- **接口安全校验**：所有内部 API 均基于本地随机生成的 `HENGZHUN_API_TOKEN` 进行常数时间（`timingSafeEqual`）鉴权。

---

## 📚 延伸文档

- [子系统架构细则、契约现状与排障手册](docs/architecture-and-invariants.md)
- [后台前端无感巡检指南](docs/background-ui-inspection.md)
- [推理模型阅卷思维链八大实证定律](docs/llm-autograding-cot-empirical-lessons.md)

---

## 📄 开源许可

本项目采用 [MIT License](./LICENSE) 授权。
