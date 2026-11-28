# 安全与隐私策略（Security & Privacy Policy）

## 🛡️ 安全设计不变量

本项目作为面向教育场景的**本地单机** AI 辅助批改与教研分析工作台，在设计之初就确立了严格的安全边界与隐私保护机制：

### 1. 密钥、凭据与学生隐私（PII）安全
- **AES-256-GCM 本地加密与原子备份自愈**：模型 API Key、自定义命名渠道池凭据、PaddleOCR Token 等在持久化到本机 `.data/model-config.enc.json` 时，必须经由 `.data/master.key` 执行 AES-256-GCM 加密，并同步维护 `.data/config-backups/model-config.enc.bak.json` 原子备份与坏档隔离恢复；凭据绝不回传渲染进程明文、不写入日志，亦绝不进入 Git 版本控制。
- **批量切题本地加密脱敏（PII Vault）**：批量 PDF/图像切题流水线（`server/batchSlicing/`、`server/piiAnonymizer.ts`）支持页眉与指定区域打码，将学生姓名、学号、考号等真实身份信息经 AES-256-GCM 加密独立落盘至本地 PII Vault（复用 `.data/master.key`），并对外部公共载荷执行防 PII 泄露校验，匿名批改后再在本地安全回填。
- **内存与日志绝对脱敏（`server/secretRedaction.ts`）**：系统日志、控制台输出以及历史诊断记录中，严格过滤 `Bearer`、`sk-`、`oc_sk_`、`AQ.`、`AIza`、`CF-Access-Client-Secret`、`x-api-key`、`x-goog-api-key` 等凭据模式以及答卷原始 Base64 图像数据。答卷图像仅记录 MIME 类型、字节大小及 SHA-256 完整性摘要。
- **本地 AGY ACP 通道环境隔离（`server/agyAcpClient.ts`）**：本地 `agy-cli://local` / `agy-cli://acp` 守护进程强制使用独立隔离 Profile 目录（`~/.hengzhun-agy`），并启用 `--include-default-customizations=false` 与 `--disable-telemetry`，避免污染交互式 CLI 配置或泄露非阅卷上下文。

### 2. 接口鉴权、出站审查与通信防护
- **本地 API 鉴权**：Electron 桌面主进程与本地 Express 服务之间的所有 `/api` 通信均强制携带每次启动随机生成的 `HENGZHUN_API_TOKEN`，服务端通过常量时间比对（`crypto.timingSafeEqual`）校验，防止时序侧信道攻击。
- **本地回环监听**：服务端默认仅绑定本地回环地址（`127.0.0.1`），随机动态分配服务端口，严禁向局域网或公网直接暴露 API 端口。
- **出站外呼安全审查（`server/outboundUrlPolicy.ts`、`server/outboundTransport.ts`）**：所有大模型与 PaddleOCR 外部 HTTP(S) 请求均校验合法协议结构并禁止在 URL 中嵌入用户名/密码（模型地址额外允许本机 `agy-cli://local` / `agy-cli://acp`）；默认直连，仅在显式配置 `HENGZHUN_MODEL_PROXY_URL` 为 HTTP(S) 地址时经由代理转发；支持按目标域名严格限定作用域的 Cloudflare Access Service Token（`HENGZHUN_CLOUDFLARE_ACCESS_HOST` / `CLIENT_ID` / `CLIENT_SECRET`）。
- **后台 UI 巡检接口开发态隔离（`electron/uiInspection.ts`）**：无感巡检控制服务仅在非打包开发态且显式设置 `HENGZHUN_UI_INSPECTION=1` 时启用，强制绑定 `127.0.0.1`、校验 32+ 字符随机令牌（`timingSafeEqual`）并拒绝带 `Origin` 头的浏览器跨站请求；生产安装包彻底关闭该入口。

### 3. 业务防事故与商用合规安全门禁
- **独立商用合规模式物理隔离（`shared/productMode.ts`）**：启用 `standalone_commercial` 模式（支持 `HENGZHUN_COMMERCIAL_MODE` / `HENGZHUN_PRODUCT_MODE` / `HENGZHUN_EDITION` 环境变量最高优先级锁定）后，服务端（`server/complianceGuard.ts`）、主进程与插件运行时（`electron/complianceGuard.ts`）与桌面前端（`src/CommercialComplianceWorkbench.tsx`）三端联动物理拦截所有第三方网阅连接器、DOM 注入、自动填分与自动点击提交，违规调用统一返回 `E_COMMERCIAL_COMPLIANCE_BLOCKED`（HTTP 403）。
- **防串题熔断门禁（`verifyQuestionAlignment`）**：在 `full_internal` 流水线任务启动、评分模板绑定与每份答卷提取前，系统强制核验当前网页题目与评分标准的题号一致性。一旦发现跨题（如网页显示第 12 题而模板为第 13 题），流水线坚决立刻自动暂停，杜绝串题误批事故。
- **防串卷三重校验（`assertSameAnswer`）**：写分与提交属于不可逆操作，系统在提交前必须对 `pageKey`、`pageToken` 与 `imageHash` 进行三重同步核验，一旦任何一项参数与当前批改结果不匹配，坚决拒绝写入并阻断自动翻页。
- **本地计分权威重算**：所有分数判定（无论大题或小题链路）最终均由本地计分引擎（`server/gradingEngine.ts`）按锁定评分标准权威重算总分，绝不采信模型自主计算的总分，且历史记录不可变（重评仅追加新版本链）。
- **大图防溢出防护**：所有答卷读取、剪贴板文件导入、切片与渲染路径统一强制执行 `shared/uiConstants.ts` 中 `MAX_IMAGE_BYTES`（25MB）上限校验，防止异常大图引发主进程或渲染进程崩溃。

---

## 🔒 边界声明与使用规范

1. **单机数据自负其责**：题目模板、答卷原图、分片历史记录、加密凭据与本地 PII 映射库均存储在用户计算机本地的 `.data/` 目录下。使用者对外分享代码、提交 Issue 或分发构建包时，**严禁附带 `.data/`、`grading-artifacts/` 或任何明文密钥/答卷文件**。
2. **AI 评分的人机协同原则**：系统内置存疑复核标记（`full_internal` 模式下支持智学网打“优”标签与进入本地人工复核列表；`standalone_commercial` 模式下强制由教师本地终审放行）。AI 扮演提效辅助角色，评卷教师作为最终成绩的法定责任人，在遇到存疑卷或网络波动时，需通过人工复核队列进行审阅与把关。

---

## 🚨 报告安全漏洞

若您在代码中发现了潜在的安全漏洞或隐私泄露风险，请通过 GitHub 私密安全通告（Private Security Advisory）或提交 Issue（**请务必先行脱敏所有私有数据与密钥信息**）与我们联系，我们会第一时间进行评估与修复。
