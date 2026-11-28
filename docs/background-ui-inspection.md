# 后台前端检查入口（所有 Agent 通用）

前端布局、内容分布、滚动和交互调试，优先使用本入口。无需前台 computer-use、系统鼠标或键盘。它启动真实 Electron 主进程、真实 preload、当前 React 源码和独立本地 API；主窗口 `show:false`，状态应始终为 `visible:false`、`focused:false`。

## 快速开始

在项目根目录运行：

```powershell
npm run ui:inspect -- start
npm run ui:inspect -- status
npm run ui:inspect -- scan --scroll
npm run ui:inspect -- stop
```

`start` 自动编译当前 Electron 源码与两个 preload，动态分配端口，等待 React 挂载，然后返回独立运行目录。命令返回后后台进程继续运行。无需单独启动 `npm run dev`。

- 默认复制项目 `.data/` 中的 SQLite WAL 历史索引库（`history.sqlite`、`history.sqlite-wal`、`history.sqlite-shm`）及原地保留的旧版历史索引与分片备份（`history.json`、`history-records/`）、答卷/题目图片（`history-assets/`）、学情缓存（`learning-analytics/`）和加密模型配置（`master.key`、`model-config.enc.json`），使用独立副本；不复用正式浏览器登录会话。
- 默认目标为本地 `/zhixue-mock`（当运行于 `standalone_commercial` 独立商用合规模式时，`start` 会自动跳过内嵌网页导航），初始化时关闭该会话的自动打开真实站点、桌面通知和页面动效。静态检查关闭动效，可避免隐藏窗口的 View Transition 快照滞后；要检查动效，可在此独立会话的设置中打开并另行验证。没有调用模型或提交分数的启动动作。
- `--empty`：使用空数据库和空模型配置，快速检查空状态。
- `--data-dir PATH`：从指定数据目录复制快照，例如桌面版的数据目录。
- `--with-artifacts`：额外复制完整 `grading-artifacts/`，检查答案切图、OCR 和模型调用审计证据时使用。默认不复制这些产物；未复制导致的证据图片缺失不应判为界面缺陷。
- `--artifacts-dir PATH`：与 `--with-artifacts` 一起指定产物源目录。
- 所有命令支持 `--session NAME`。多个 Agent 应使用不同名称，例如 `--session layout-review`，避免互相切页。默认名为 `default`；同名运行中的会话不会被覆盖。

输出位于 `tmp/ui-inspection/<session>/<启动时间>/`，包含 `ready.json`、`connection.json`、`screenshots/`、`scan.json`、API/Electron/worker 日志、独立数据及浏览器 profile。`tmp/` 已被 Git 忽略。排查启动错误先读本目录的 `error.json` 和日志。`start` 可能需要复制较多历史图片；启动未完成时继续检查该进程的输出，勿重复启动同名会话。

### Windows 非持久 Shell 防 Job Object 回收与 Worktree 隔离说明

- **防后台 worker 被 Windows Job Object 提前回收**：在部分 Agent 执行器或短生命周期 PowerShell 会话中，普通命令退出时操作系统会通过 Job Object 自动终止其派生子进程，导致 `ui:inspect start` 返回后立刻出现 `fetch failed`。此时请改用**常驻后台任务（daemon）**启动并在同一进程内托举等待 `$ready.workerPid`（示例如下），后续所有 `status`/`navigate`/`evaluate`/`screenshot`/`stop` 命令按常规执行，调用 `ui:inspect -- stop` 后该托举进程自动干净退出、零孤儿进程：

```powershell
# 在 daemon / 常驻终端中运行，直到另行执行 ui:inspect -- stop
$out = npm run ui:inspect -- start --session my-review --data-dir tmp/formula-stress-data | Out-String
$ready = ($out -split "`r?`n" | Where-Object { $_.Trim().StartsWith('{') } | Select-Object -Last 1) | ConvertFrom-Json
if ($ready.workerPid) { Wait-Process -Id $ready.workerPid }
```

- **Git Worktree 独立依赖**：在新建的隔离 worktree 中运行 `ui:inspect` 前，若该目录缺少 `node_modules`（报找不到 `tsc` 等），先在当前 worktree 执行 `npm ci --prefer-offline` 独立安装，严禁跨目录修改主仓文件。

### 全系统公式渲染压测数据集巡检指引

如需在零触碰主仓 `.data/` 的前提下系统巡检复杂数学、物理、化学（`\ce`/`\pu`）、Markdown GFM 表格、货币/代码隔离、历史脏数据与 A4 打印排版，可先生成隔离压测数据集再启动巡检：

```powershell
node scripts/seed-formula-stress-data.mjs
npm run ui:inspect -- start --session formula-verify --data-dir tmp/formula-stress-data
```

- **建议必检路由与双视口**（标准桌面视口 + `1180×720` 最小窗口）：
  - `/`、`/templates`、`/templates/f0000000-0000-4000-a000-000000000001`（含进入编辑态验证 `<MaterialFormulaPreview />`）；
  - `/history`、`/history/f0000000-0000-4000-b000-000000000001`、`/history/f0000000-0000-4000-b000-000000000002`、`/history/1b7424ee-475c-4a80-8f08-6f2dcb4bfebc`；
  - `/analytics`、`/analytics/f0000000-0000-4000-a000-000000000001`（含「左错右优对比」与「课堂投屏」弹窗）、`/analytics/b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb`；
  - `/analytics-print/f0000000-0000-4000-a000-000000000001/full_report`、`/analytics-print/b8670dcb-8e3d-4f8e-8ee2-9e39ab066ffb/full_report`、`/logs`。
- **公式专项硬门禁**：DOM 核验 `.katex-error === 0`、无异常裸露 LaTeX 源码（`$...$`/`\frac`/`\sqrt`）、无英文/标识符（如 `snake_case_id`、`and/or`、`$10`）被误送入 KaTeX、A4 打印与黑板板书零滚动条且零截切、首屏无 `KaTeX_Main` FOIT 缺字，并且必须逐张打开真实 PNG 截图肉眼复核。

## 单页截图与尺寸检查

```powershell
npm run ui:inspect -- navigate --path /history
npm run ui:inspect -- screenshot --name history
npm run ui:inspect -- layout
npm run ui:inspect -- resize --width 1180 --height 720
npm run ui:inspect -- screenshot --name history-small
```

`resize` 参数是 Electron 外窗 DIP 尺寸，受产品最小尺寸 1180×720 约束；真实内容区、系统缩放与截图像素尺寸以 `status` 返回值为准。

主页面和离屏内嵌网页使用相同的本机 `devicePixelRatio`，不再将内嵌网页强制为 100% DPI。`status.dpi` 返回缩放比例和有效 DPI（本机当前为 1.25 / 120 DPI，即 Windows 125%）；迁移到其他显示器后按实际值读取，不硬编码 1.25。截图按原始像素保存，比较布局时同时核对 DIP 视口和 DPI。

`layout` 返回视口、标题位置、滚动容器、横向越界元素、图片加载状态及正文。它不读取 input 值。DOM 几何检查用于定位线索，最终须打开实际截图确认；SVG/KaTeX 内部形状不应被直接当成页面溢出。

`screenshot` 默认 `--target composite`：分别截取真实主页面和已挂载的内嵌网页，按实际视图坐标、尺寸和系统缩放合成 `<name>.png`，同时保留 `.host.png` 与 `.target.png` 原始文件。内嵌网页在检查模式使用离屏渲染，并将其布局视口同步为原生视图尺寸，避免隐藏 `WebContentsView` 的 `UnknownVizError` 及全窗口尺寸错配。普通运行仍使用原生渲染。

- `--target host`：只截 React 桌面页面，内嵌网页位置会显示占位内容。
- `--target target`：只截内嵌阅卷网页。
- 无内嵌视图的页面，合成图就是主页面截图。
- 截图输出绝对文件路径，Agent 应使用图像查看工具实际打开后再评价，不能仅依据 DOM 文本声称“看过界面”。

## 整体巡检覆盖

```powershell
npm run ui:inspect -- scan
npm run ui:inspect -- scan --scroll
```

覆盖工作台（`/`）、学情洞察（`/analytics`）、评分标准（`/templates`）、批改记录（`/history`）、运行日志（`/logs`）、教师模型（`/models`）、浏览器诊断（`/debug/browser`）、插件诊断（`/debug/plugins`）、应用设置（`/settings`）九个主入口。每页保存截图和 `.layout.json`，汇总写入 `scan.json`。

`--scroll` 以约 85% 视口高度逐段滚动 `main` 并截图，最多每页 20 段，保留重叠区域。默认 `scan` 只截各页首屏。它不会自动展开所有折叠项、弹窗或详情记录；这些状态须按下节操作后截图。嵌套滚动容器也需要分别操作。长页面超过 20 段时可自行继续滚动。

## 后台操作与任意布局查询

先把代码写入 UTF-8 JavaScript 文件，再传 `--file`，避免 PowerShell 引号和 `$()` 插值问题。文件最后一个表达式的值为返回值；支持返回 Promise。

例如创建 `tmp/inspect-current-page.js`：

```js
(() => {
  const main = document.querySelector('main');
  main.scrollTop = 600;
  return { path: location.pathname, scrollTop: main.scrollTop };
})()
```

```powershell
npm run ui:inspect -- evaluate --file tmp/inspect-current-page.js
npm run ui:inspect -- screenshot --name scrolled
```

可用 DOM `.click()` 展开“高级筛选”、打开已有答卷详情或图片预览；可用原生 input setter 配合 `input` / `change` 事件操作 React 表单。导航可用 `navigate --path /templates/<id>`、`/templates/new`、`/analytics/<templateId>`、`/history/<recordId>`、`/ambient`、`/jobs/current`、`/jobs/new`（注意：`navigate --path` 仅接受不含 `?` 与 `#` 的纯路径，如需进入带查询参数的子模式如 `/templates/new?mode=paper` 整卷批量导入，请通过 `evaluate --file` 点击页面对应入口链接或切换标签）。`navigate` 优先点击真实导航链接，无对应链接时通过 history/popstate 进入应用路由，保留 React 对内嵌网页的挂载/卸载管理。

`evaluate --target target --file tmp/target-inspection.js` 在内嵌网页中执行；默认 `target=host` 在 React 桌面页面执行。也可从 host 使用真实 `window.electronHost` IPC 桥操作测试页面。

`status.renderer.ready` 只表示 React 已挂载，`navigate` 附加短暂等待；它们不保证异步数据、图片或某个业务状态已就绪。复杂操作应在脚本中等待所需 DOM 条件，控制在 30 秒内，再截图。不要把“加载中”的早期截图当成稳定布局。

## 直接接口协议

除 CLI 外，任何语言均可读取当前会话的 `current.json` 找到运行目录，再读取 `connection.json`，使用其中的 `url` 和 `token` 请求：

```text
POST <url>/command
Authorization: Bearer <connection.json 中的 token>
Content-Type: application/json
```

请求体：

| action | 其他字段 | 结果 |
|---|---|---|
| `status` | 无 | 隐藏/焦点状态、视口、真实 IPC 存在性和内嵌视图边界 |
| `navigate` | `path`，如 `/history` | 通过应用路由进入本地路径，自动保留 `electron=1` |
| `evaluate` | `expression`；`target: host/target` | 对应真实 renderer 的表达式结果 |
| `resize` | `width`, `height` | 调整后内容区尺寸 |
| `screenshot` | `name`；`target: host/target/composite` | 原始 PNG 路径和合成所需坐标；PNG 合成由 CLI 完成 |
| `close` | 无 | 退出该检查实例；worker 随后关闭 API 和 Vite |

成功返回 `{ "ok": true, "result": ... }`；命令无效为 HTTP 400，访问无效为 401，执行失败为 500。相同会话的命令按序执行，`close` 可越过挂起命令结束实例。不要把 `connection.json` 中的令牌打印到报告。

接口仅在显式检查模式和开发版启用，打包版不启用；普通桌面启动不会开放检查端口。相关实现：`scripts/ui-inspect.mjs`、`electron/uiInspection.ts`，接入点为 `electron/main.ts` 与 `electron/preload.ts`。

## 验收边界

此入口用于真实 React 排布、页面交互、证据展示和本地模拟站点的后台检查。合成截图不包含系统标题栏、Mica 桌面合成效果、Windows 原生文件对话框。真实智学网/睿芽云登录后的写分、提交与翻页，仍按 AGENTS.md 的真实环境验收要求执行；主导航巡检不代表所有业务状态都已验收。
