# Task 7 液态玻璃设计语言重构 — 持久化研发台账（R&D Ledger）

> **任务代号**：`task7-liquid-glass`  
> **规范 SSOT**：`docs/design-system/liquid-glass-spec.md`  
> **适用范围**：衡准（EquiGrade）桌面端全面视觉材质升级，并沉淀可跨 **衡准 EquiGrade × Cloudstay** 复用的 `src/design-system/*` 液态玻璃原语引擎  
> **台账维护者**：`spec-researcher`（阶段一初始化，后续每轮改造与真机盲审结论均在此持续追加实证记录）

---

## 1. 阶段一：权威规范、开源光学物理与设计词表深度实证调研（2026-11-28）

### 1.1 调研来源与一手实证摘要

| 序号 | 调研对象与实访地址 | 获取状态 | 核心实证提取结论 |
|---|---|---|---|
| **1** | **Apple Liquid Glass 官方技术总览与 HIG Materials**<br>`https://developer.apple.com/tutorials/data/documentation/technologyoverviews/liquid-glass.json`<br>`https://developer.apple.com/tutorials/data/documentation/technologyoverviews/adopting-liquid-glass.json`<br>`https://developer.apple.com/tutorials/data/documentation/SwiftUI/Applying-Liquid-Glass-to-custom-views.json`<br>`https://developer.apple.com/tutorials/data/design/human-interface-guidelines/materials.json` | HTTP 200 一手 JSON 直取 | 1. 确立三大支柱：**Hierarchy / Harmony / Consistency**。<br>2. 严格区分 **Liquid Glass（仅限悬浮导航与功能控制层）** 与 **Standard Materials（内容层内部分层）**，明确警告 *“Don't use Liquid Glass in the content layer”* 与 *“avoid layering Liquid Glass elements on top of each other”*。<br>3. 明确 `regular`（文本承载主力）vs `clear`（高透媒体浮层，亮底需叠 **35% 暗色压暗层**）。<br>4. 明确 **Scroll Edge Effects**（滚入内容模糊渐隐保护可读性）、**GlassEffectContainer**（限制同屏玻璃数量以保性能）、四级 **Vibrancy** 文字体系及 **Reduced Transparency / Reduced Motion / Increased Contrast** 无障碍降级规则。 |
| **2** | **`Kyant0/AndroidLiquidGlass` 开源库源码实测**<br>`https://github.com/Kyant0/AndroidLiquidGlass`（`kmp` 分支，4,849 Stars，Apache-2.0）<br>实读源码：`internal/Shaders.kt`、`effects/Lens.kt`、`effects/ColorFilter.kt`、`highlight/HighlightStyle.kt` | HTTP 200 源码直读 | 1. **SDF 中心零畸变铁律**：`if (-sd >= refractionHeight) return content.eval(coord);` 确保文字内部绝对不扭曲。<br>2. **边缘折射曲线**：`circleMap(x) = 1 - sqrt(1 - x²)` 配合 `gradSdRoundedRect` 与 `depthEffect` 径向分量。<br>3. **7 频段角部色散**：`chromaticAberration * (x*y)/(hx*hy)` 采样红橙黄绿青蓝紫 7 路纹理——结论：在 Electron DOM 下不采用 WebGL 抓帧强搬，改用轻量双色相光学高光边线。<br>4. **Vibrancy 矩阵**：Rec.709 亮度系数 `(0.213, 0.715, 0.072)`，默认饱和度 `1.5f`。<br>5. **定向镜面高光**：默认 `45°` 法线点积 `pow(abs(dot(grad, normal)), falloff)` + 加法混合（`alpha = 0.5 / 0.38`）。 |
| **3** | **Web / Chromium / Electron 43.3.0 物理折射参考**<br>`https://kube.io/blog/liquid-glass-css-svg/` + 本仓 `package.json`（Electron `^43.3.0`, React `^19.1.1`, Vite `^7.0.0`, Vitest `^3.2.0`） | HTTP 200 全文提取 + 本地核验 | 1. 仅 Chromium 支持 `backdrop-filter: url(#svg-filter)`，Electron 43.3.0 原生具备此能力。<br>2. **Convex Squircle** 截面 $y=\sqrt[4]{1-(1-x)^4}$ 在拉伸为胶囊/长工具条时无内折痕，优于圆弧截面。<br>3. 8-bit RGBA `<feDisplacementMap>` 中心严格 `R=128, G=128` 零位移；动态改尺寸/逐帧改 `<feImage>` 开销高，因此必须**静态预生成 + LRU 缓存 + 限制紧凑胶囊并发上限**。<br>4. 明确排除 WebGL/Canvas 实时抓帧方案（无法零拷贝采样活体 DOM / KaTeX / Electron `WebContentsView`）。 |
| **4** | **Topinspo 精准设计语言词表**<br>`https://topinspo.design/vocabulary?feel=new`（解析全部 85 项词条，含 30 项 `addedAt` 新增 `feel=new` 词条） | HTTP 200 全量解析（85/85） | 提取出涵盖 Spacing / Typography / Color / Shape / Depth / Motion / Layout & UI / AI Patterns 的精准设计词表（`Key-Value Alignment`、`Tabular Numbers`、`Shortcut Hint`、`Middle Truncation`、`Status Dot`、`Concentric Radius`、`Hairline Border`、`Edge Fade`、`Sticky Header`、`Floating Bar`、`Layered Shadow`、`Origin-Aware Motion`、`Loading Button`、`Secret Field`、`Thinking Disclosure`、`Approval Gate` 等），并建立反“AI 模具味”负面清单。 |
| **5** | **衡准既有美学与代码基线核查**<br>主仓 `design-directions.md`、`design-research.md`<br>本仓 `docs/workbench-redesign/*`、`src/desktop.css`（前 180 行只读核查） | 本地实读核验 | 1. 保留 **Platinum Pearl（`#eef2f9`）** 日间冷铂金与 **Obsidian Champagne（`#090c12` / `#e5b869`）** 夜间暗室定位及 `#141a26` 深钛光学暗井。<br>2. 确认旧版 `src/desktop.css` 存在三大结构缺陷：① `L122` 硬切 Grid 导致顶底栏下方无内容穿底；② `L14/L176` 对整块 `.desktop-main` 挂 `backdrop-filter` 且让内容卡片跟随透明度滑块，构成“内容层玻璃化 + 玻璃叠玻璃”；③ `L126` 靠静态紫色/多色径向光斑假装透底且缺乏完整暗态 Token 矩阵。 |

---

## 2. 技术选型与蜂群跨角色接口对齐记录

### 2.1 架构选型定案（Phase 1 Decision Record）
- **决策 1 — 双层混合光学引擎（Hybrid Optical Engine）**：
  - **Tier A（`refraction="optical"`）**：Snell + Convex Squircle 静态预生成 SVG `<feDisplacementMap>`（中心安全区 `R=128, G=128` 零扭曲），由单例 `GlassFilterRegistry` LRU 缓存管理，同屏并发上限 **`maxOpticalSurfaces = 4`**，仅限紧凑导航胶囊、紧凑悬浮工具条与自动保存药丸；
  - **Tier B（`refraction="vibrancy"`）**：GPU 合成器快路径 `backdrop-filter: blur() saturate() brightness()` + 双层 CSS 定向镜面高光 + `Layered Shadow` + `rAF` 节流指针微光，供命令面板、弹窗、可折叠队列轨、Popover 等大面积浮层使用。
- **决策 2 — 编程级防“玻璃叠玻璃”守卫与 Portal 深度重置**：
  - 采纳 `glass-architect`（板贴 `#7`）提出的 `GlassContext` 深度计数守卫（`glassDepth > 0` 自动降级为 `data-glass-degraded="nested-inner"` 并告警）；
  - 采纳 `desktop-ui`（板贴 `#8`）提出的 `GlassPortalBoundary`（`isolateDepth`）契约，解决 `createPortal` 渲染的独立浮层因 React Context 继承被误判为嵌套玻璃的问题。
- **决策 3 — 明暗双态双挂载与 WCAG 2.1 实算门禁**：
  - `data-theme="light" | "dark"` 同步挂载于 `document.documentElement` 与 `.desktop-shell`（支持 `system` 自动回落）；
  - 全部明/暗、`regular`/`clear` 前景与最坏穿透背景组合均通过 Node sRGB 相对亮度实算（主文字 $\ge 7.18:1$ AAA，次级与语义色全部 $\ge 4.66:1$ AA+）。
- **决策 4 — 穿底滚动与 Electron `WebContentsView` 双模式边界**：
  - 普通滚动页全面切换为 `100vh` 全高穿底滚动 + `--lg-chrome-top-offset (60px)` / `--lg-chrome-bottom-offset (42px)` 安全距 + `ScrollEdgeVeil`；
  - 原生 `WebContentsView` 激活态保留非重叠几何安全带，任何 L2 弹窗/命令面板/Popover 开启时自动隐藏原生 `WebContentsView`。
- **决策 5 — 跨项目复用边界**：
  - `src/design-system/*` 零衡准业务词汇耦合，采用 `--lg-*` 统一命名空间，Cloudstay 仅需覆写 6 组 Preset Token 即可完整继承光学物理与无障碍能力。

### 2.2 阶段一交付物清单
1. `docs/design-system/liquid-glass-spec.md` — 《Liquid Glass 设计语言规范书（v1.0.0）》定稿；
2. `docs/rd-logs/task7-liquid-glass-ledger.md` — 本研发台账初始化。

---

## 3. 阶段二：`src/design-system/*` 引擎实现与单测记录（待 `glass-architect` 合流后回填）

- **负责人**：`glass-architect`
- **计划交付**：`tokens.css`、`surfaces.css`、`refractionMap.ts`、`capabilities.ts`、`GlassFilterRegistry.tsx`、`GlassContext.tsx`、`usePointerSheen.ts`、`useScrollEdgeState.ts`、全套 Primitives（`GlassSurface`、`GlassControl`、`GlassNavBar`、`GlassToolbar`、`GlassSheet`、`GlassPopover`、`GlassPortalBoundary`、`ScrollEdgeVeil`）及全量 Vitest 单测。
- **验收状态**：`[PENDING]`（待规范合流后进入实现）

---

## 4. 阶段三：桌面端悬浮壳层克制化落地记录（待 `desktop-ui` 合流后回填）

- **负责人**：`desktop-ui`
- **计划交付**：`src/desktop.css`、`src/styles.css`、`src/DesktopApp.tsx` 接入 `src/design-system/*`，完成明/暗双态切换、全高穿底滚动容器、`ScrollEdgeVeil`、轻量命令面板（`Ctrl+K`）及全套 L1 保护校验；严守任务 1/2/3/6 文件零触碰红线。
- **验收状态**：`[PENDING]`（待阶段二引擎合流后启动）

---

## 5. 阶段四：真机 Electron 视觉盲审与多轮打磨记录（待 `visual-auditor` 回填）

### 5.1 改造前真机视觉基线（Baseline Audit — `visual-auditor` `#10` & `ia-auditor` `#9` 实证闭环）
- **负责人**：`visual-auditor`（真机 Electron 实拍） / `ia-auditor`（源码 DOM 与架构审计）
- **采集状态**：`[DONE]`（2026-11-28，隐藏 Electron 会话 `--session lg-baseline`，只读数据副本 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\inspect-data`，21 张 PNG 逐张盲审完毕且会话已 `stop`）
- **实证资产绝对路径**：
  - 巡检输出目录：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\ui-inspection\lg-baseline\2026-11-28T11-42-27-929Z`
  - 全量 DOM 指标 JSON：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\ui-inspection\lg-baseline\2026-11-28T11-42-27-929Z\baseline-audit-metrics.json`
  - 代表性基线全窗对比图：
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\baseline-dashboard-std.png`
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\baseline-history-std.png`
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\baseline-history-detail-std.png`
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\baseline-analytics-large-std.png`
    - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\baseline-settings-std.png`
- **基线检出 P0/P1 核心痛点（改造必解）**：
  1. **P0 三重 `backdrop-filter: blur(20px)` 叠加 + 死板硬切无穿底**：`header.optical-top-chrome` + `main.desktop-main` + `header.desktop-page-header` 三层糊模糊，且空白加载态（`std-05-history-detail-gaosan.png`）暴露 `.desktop-shell::after` 径向蓝斑污渍。
  2. **P0 垂直与水平滚动硬刀切**：`/analytics` 下滚 `480px` 在顶栏黑线处生硬切断；`.analytics-cohort-strip`（`/history`）与 `.optical-evidence-capsules`（`/history/:id`）右侧水平硬切文字，零边缘羽化。
  3. **P1 窄屏 `1180×720` 垂直视口过度压缩**：`/` 顶部四层叠栏 + 底栏占去 `33.1%`（`~226px / 683px`）；`/history/:id` 冗余 79px `desktop-page-header` 将原卷暗井压榨至仅 `333px` 高。
  4. **P1 暗色模式缺失与内联 `teacherUiTokens` 锁死隐患**：`src/DesktopApp.tsx:7104-7115` 将 `shared/uiConstants.ts` 浅色变量以内联 `style` 写入 `.desktop-shell`，必须在落地暗色模式前移出内联样式交由 `[data-theme]` 接管；同时全仓缺少 `prefers-reduced-transparency` 与 `prefers-contrast: more` 支持。
  5. **P1 `z-index` 割裂与顶栏内嵌 Popover 嵌套风险**：`.desktop-shell > * { z-index: 1 }` 形成堆叠陷阱，`.optical-diag-popover` 嵌在顶栏 DOM 内必须 Portal 至顶层并挂载 `GlassPortalBoundary`。
  6. **须死守的 L1 既有优点**：暗井原卷手写笔迹与学情页 KaTeX 公式当前锐利清晰，改造绝不允许对其施加任何玻璃雾化。

### 5.2 改造后正式真机盲审轮次（Round 1+ 一票否决门禁）
- **六道硬性验收门禁（对齐 `#10` `visual-auditor`）**：
  1. **真实穿底与零伪玻璃**：`<main>` 移除 `backdrop-filter`；`/history`、`/analytics`、`/models`、`/settings` 实拍 `scrollTop=0` vs `scrollTop=480` 肉眼可见平滑穿底 + 光学高光 + `ScrollEdgeVeil`（含水平滚条羽化），零静态假光斑污渍；
  2. **零玻璃叠玻璃（Glass-on-Glass = 0）**：全 DOM 任意 `backdrop-filter != none` 节点不得存在同轴祖先/重叠后代亦具 `backdrop-filter`；
  3. **L1 神圣不可侵犯 + WCAG 对比度**：明/暗双态下原卷暗井、红框证据、KaTeX 公式、得分树、学情表、打印讲义 100% 实面高对比，玻璃面文字 $\ge 4.5:1$、非文本控件 $\ge 3.0:1$；
  4. **`1180×720` 零溢出且垂直视口不退化**：横向溢出元素数 = `0`，顶栏新增主题切换/`Ctrl+K` 不折行，`/` 与 `/history/:id` 有效阅卷高度不低于基线；
  5. **明/暗双态 + 无障碍降级实拍闭环 + `WebContentsView` 防穿模**：`/settings` 可实时切换 Light/Dark/System 及 `solid`/`reduced-transparency` 降级，暗色零浅色内联残留，打开弹窗/命令面板/Popover 时不出现原生网页穿模；
  6. **教师 UX 四道红线零退化 + 切换流畅**：不引入新机器术语、公式零错乱、答卷切换流畅无闪烁。
- **状态**：`[PENDING]`
