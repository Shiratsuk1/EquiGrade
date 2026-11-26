# 衡准系统生产环境全景深度巡检与稳定性加固手册

> **执行基线**：2026-11-22  
> **安全锚点分支**：`checkpoint-before-stability-audit-20261122`  
> **生产验证状态**：`tsc -b && vite build` (Exit Code 0), `vitest run` (79 passed, 717 tests passed, 0 failed)

---

## 一、 快速单项回退指南（Rollback Runbook）

所有加固动作均遵循**最小侵入式与高内聚原则**。若在后续实际生产部署中需要撤销任意单项，可在 `C:\Users\Yumemizuki\Documents\ChatGPT\改卷系统` 下执行：

| 隐患编号 | 加固领域与故障场景 | 核心影响文件 | 一键单独撤销方式 |
| :--- | :--- | :--- | :--- |
| **STAB-01** | 测试套件配置隔离与分片存储测试断裂修复 | `vitest.config.ts`<br>`server/robustPartitionedCrop.test.ts` | `git apply -R patches/STAB-01-test-suite-isolation.patch` |
| **STAB-02** | 大模型调用重试退避算法、Full Jitter 与网络错误解包 | `server/modelRequestPolicy.ts`<br>`server/modelRequestPolicy.test.ts` | `git apply -R patches/STAB-02-model-retry-backoff.patch` |
| **STAB-03** | Windows 平台文件原子重命名锁容错自愈 | `server/jsonFileCache.ts` | `git apply -R patches/STAB-03-json-cache-rename-retry.patch` |
| **STAB-04** | 历史分片单点损坏故障隔离与安全降级 | `server/historyStore.ts` | 还原 `readDatabaseSnapshot` 分片加载 try-catch 保护 |
| **STAB-05** | 自适应切片空参数与空 Buffer 快速短路防御 | `server/robustPartitionedCrop.ts` | `git apply -R patches/STAB-05-crop-empty-short-circuit.patch` |
| **STAB-06** | Express 全局错误中间件流式响应 `res.headersSent` 防重入 | `server/index.ts` | 移除 `if (res.headersSent) return next(error);` 保护 |
| **STAB-07** | 系统日志滚动压缩临时文件原子写入与损坏预防 | `server/systemLog.ts` | 还原 `enqueuePersistedEntry` 压缩写逻辑 |
| **STAB-08** | Electron 宿主主进程本地 API 30s 兜底超时熔断 | `electron/main.ts` | 还原 `apiJson` 的 AbortSignal 配置 |

若需**全局无损撤销所有修改回到起点**：
```bash
git checkout checkpoint-before-stability-audit-20261122
```

---

## 二、 生产环境全景巡检与加固矩阵详解

### 1. 网络与大模型容错层（LLM & Network Resilience）
* **【STAB-02】重试退避与多模态网络故障识别加固**
  * **隐患排查**：
    * 惊群冲突（Thundering Herd）：旧退避抖动只有固定的 `0~250ms`，并发多卷遭遇 429 时极易在同一时间窗二次撞车；
    * 传输异常漏判：Node.js `undici` 内部错误（如 `UND_ERR_SOCKET`）、临时 DNS 故障（`EAI_AGAIN`、`ENOTFOUND`）、TLS 握手重置、以及被 `AggregateError` 包装的 socket 挂起，原正则无法直接解包；
    * 状态码扩展与欠费精准分流：扩展支持 Cloudflare 网关故障码（`520, 521, 522, 523`）与 Anthropic 专属过载（`529`）；在 429 响应中精准区分「频率超限（Rate Limit，应退避等待）」与「真正余额耗尽（`insufficient_quota` / `余额不足`，立即中断报错，不让老师无谓等待几十秒）」。
  * **加固落地**：
    * 重写 `server/modelRequestPolicy.ts` 中的 `modelRetryDelay`，引入覆盖 0.5x ~ 1.2x 的 Full Jitter 散列退避算法；
    * 实现 `extractErrorChainMessages` 递归解包错误链与 `AggregateError`；
    * 编写完整专属单元测试套件 `server/modelRequestPolicy.test.ts`（13 项用例）。

---

### 2. 测试基础设施与防劣护城河（Test Infrastructure）
* **【STAB-01】测试目录污染与历史分片存储测试断裂**
  * **隐患排查**：`vitest.config.ts` 漏排除 `**/.data/**` 导致备份测试报错；`robustPartitionedCrop.test.ts` 未适配分片存储抛出 `Cannot read properties of undefined`。
  * **加固落地**：排除备份目录；重写切片防御测试适配分片数据源，改用考生特征动态锚定真实留白卷，杜绝硬编码索引漂移。

---

### 3. 数据持久化与存储韧性（Storage Resilience）
* **【STAB-03】Windows 环境文件原子重命名锁容错自愈**
  * **隐患排查**：Windows 下杀毒软件或索引服务在写入临时文件瞬间持有句柄，导致 `rename` 抛出 `EPERM/EBUSY`。
  * **加固落地**：在 `server/jsonFileCache.ts` 中实现带有指数微退避的 `atomicRenameWithRetry`（3 次微重试：25ms, 50ms, 75ms）。
* **【STAB-04】历史分片单点损坏故障隔离与安全降级**
  * **隐患排查**：单卷历史记录分片 JSON 损坏会导致整个 `historyStore` 启动瘫痪。
  * **加固落地**：在 `server/historyStore.ts` 引入单点故障隔离，单分片损坏降级为空列表并报警，其余健康试卷 100% 正常运行。
* **【STAB-07】系统日志持久化滚动压缩临时文件原子写入**
  * **隐患排查**：`system-log.jsonl` 达到 2000 行触发 1000 行压缩时直接覆盖写，若在写入时突发断电或重启会导致文件损坏截断。
  * **加固落地**：改用临时文件原子写入（`temp + rename + finally rm`），确保日志滚动 100% 原子安全。

---

### 4. 服务网关与图像流韧性（Gateway & Image Pipeline）
* **【STAB-05】自适应切片空参数与空 Buffer 快速短路防御**
  * **隐患排查**：`robustPartitionedCrop.ts` 在传入空 Buffer 或空题目配置时仍执行全图 Sharp 解码与灰度统计，浪费大量内存甚至抛错。
  * **加固落地**：在方法入口增加短路保护，空参数立即返回 `{}`。
* **【STAB-06】Express 全局错误中间件流式响应防重入**
  * **隐患排查**：SSE 流式传输或已发送部分响应头时若抛出错误，错误中间件再次调用 `res.status().json()` 会触发 Node 核心致命异常 `ERR_HTTP_HEADERS_SENT`。
  * **加固落地**：首行拦截 `if (res.headersSent) return next(error);`。
* **【STAB-08】Electron 宿主主进程本地 API 30s 兜底超时熔断**
  * **隐患排查**：`electron/main.ts` 中的 `apiJson` 缺少超时机制，本地子进程若处于密集计算挂起，可能导致 Electron 主进程无限等待窗口无响应。
  * **加固落地**：默认接入 `AbortSignal.timeout(30_000)` 超时熔断保护。

---

## 三、 全量回归实测指标证明

1. **类型检查与构建验证**：
   ```bash
   npm run build
   ```
   * 结果：`tsc -b && vite build`，**Exit Code 0**，0 错误，构建耗时 2.06 秒。
2. **全量单元与集成测试套件**：
   ```bash
   npm test
   ```
   * 结果：**79 个测试文件全通，717 项测试用例全部通过，0 项失败，4 项跳过**。
