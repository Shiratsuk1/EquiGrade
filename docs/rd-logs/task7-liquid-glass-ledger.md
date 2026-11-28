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

## 3. 阶段二：`src/design-system/*` 引擎实现与单测记录（已完成并合流）

- **负责人**：`glass-architect`（独占目录 `src/design-system/*`）
- **状态**：`[DONE · PASSED]`
- **提交与合流链**：
  1. **初版实现**：`dac9e62`（22 个文件，合流至 `feat/liquid-glass-design-system`）
     - 样式与 Token：`styles.css`、`tokens.css`（完整 `--lg-*` 明/暗双态 Platinum Pearl / Obsidian Champagne + `system` 自动解析 + L0/L1/L2 语义变量 + Z-Index 阶梯 + 悬浮安全距 + L2 专用桥接 + 无障碍媒体查询降级）、`surfaces.css`；
     - 光学引擎与预算：`optics/refractionMap.ts`（Snell + Convex Squircle $h(x)=\sqrt[4]{1-(1-x)^4}$ 无损 PNG 位移图生成 + 中心安全区恒 `R=128,G=128` + 32 项 LRU 缓存）、`optics/GlassFilterRegistry.tsx`（单例隐藏 SVG `<defs>` 滤镜池 + 同屏 `maxOpticalSurfaces = 4` 硬上限）、`optics/capabilities.ts`、`optics/contrast.ts`（WCAG 2.1 对比度工具）；
     - 上下文与防嵌套守卫：`context/GlassContext.tsx`（`GlassProvider` 同步 `html[data-theme]`、`GlassPortalBoundary` 深度归零、`glassDepth > 0` 自动降级 `data-glass-degraded="nested-inner"` + `onNestingViolation` 告警）；
     - 钩子与原语：`hooks/usePointerSheen.ts`、`hooks/useScrollEdgeState.ts`、`primitives/GlassSurface.tsx`、`GlassControl.tsx`（多态 `as="button"|"a"|"div"|"span"`，零 `backdrop-filter`）、`GlassNavBar.tsx`、`GlassToolbar.tsx`、`GlassSheet.tsx`、`GlassPopover.tsx`（16px 钳位翻转）、`ScrollEdgeVeil.tsx`（支持 `top|bottom|both|left|right|horizontal` + `getScrollMaskStyle`）；
     - 单元测试：`__tests__/refractionMap.test.ts`、`capabilitiesAndBudget.test.ts`、`contrastAndTokens.test.ts`（含 §7 全量 WCAG 断言与 §11.2 零衡准业务词汇守门）、`primitivesAndGuards.test.tsx`（共 4 文件 20 项新增断言）。
  2. **第 1 轮真机盲审精修**：`e9464c6`（主工作树合流提交 `1d0d9ae`，6 个文件）
     - `[P1-1]` `ScrollEdgeVeil` 新增 `--lg-edge-veil-seal: 10px`（默认总高 `36px`）与 `sealPx` prop，在窗口外缘 `0–10px` 实色封边彻底封死外缝半字漏出；
     - `[P1-2]` `useScrollEdgeState` 新增 `MutationObserver` + 首子元素 `ResizeObserver`，异步加载列表自动重算羽化；
     - `[P2-1]` 暗态 Obsidian Champagne 45° 镜面高光棱边微提亮（`--lg-glass-rim-specular-top: 0.24→0.34`、`--lg-glass-rim-gradient` 顶角 `0.28→0.38` / 底角香槟 `0.18→0.24`）。
- **构建与测试实证（Exit Code 0）**：`npm run build` 通过；`npm test` 全量 `117 passed | 6 skipped (123)`，`935 passed | 125 skipped (1060)`，0 失败。

---

## 4. 阶段三：桌面端悬浮壳层克制化落地与多轮精修记录（已完成并合流）

- **负责人**：`desktop-ui`（独占文件 `src/main.tsx`、`src/DesktopApp.tsx`、`src/DesktopCommandPalette.tsx`、`src/desktop.css`、`src/styles.css`；严守任务 1/2/3/6 文件零触碰红线）
- **状态**：`[DONE · PASSED]`
- **提交与合流链**：
  1. **初版全量接入**：`b111b9c`（5 个独占文件）
     - 移除 `.desktop-main` 与 `.desktop-page-header` 的 `backdrop-filter`，清除 `.desktop-shell::after` 静态蓝斑污渍，弹窗/灯箱遮罩改为纯色 Scrim；
     - 非浏览器页全面改造为全高穿底滚动容器 + 顶部悬浮 `GlassNavBar` + 底部悬浮 `GlassToolbar` + 顶/底 `ScrollEdgeVeil` + 水平胶囊羽化；
     - 剥离 `DesktopApp.tsx` 内联 `teacherUiTokens` 颜色覆盖，打通 Platinum Pearl / Obsidian Champagne / System 三态切换与 L2 专用透明度/模糊滑块；
     - 新增轻量 `Ctrl+K` 命令面板（`DesktopCommandPalette.tsx`），诊断 `GlassPopover`、确认弹窗与命令面板开启时自动隐藏原生 `WebContentsView` 防穿模；
     - 修复 `1180×720` 窄屏顶栏收敛、历史表反向 `min-width: 850px` 缺陷及 `/history/:id` 原卷暗井视口高度（`333px → 377px`，`+44px`）。
  2. **第 1 轮真机盲审精修**：`d20337c`（主工作树合流提交 `ff8da86`，仅改 `src/DesktopApp.tsx`、`src/desktop.css`）
     - 清零 `[P0-1]` 暗色 `/analytics` 讲义与 KaTeX 白底白字（零触碰 `src/analytics/*`）、`[P0-2]` 暗色 `/models` 25+ 亮白块、`[P0-3]` 其余 5 路由暗态亮白控件、`[P0-4]` `/models` 滚动态 `.desktop-page-header` 滞留遮盖；
     - 落实 `[P1-1]` 0–10px 外缝实色封边协同、`[P1-2]` `.analytics-cohort-strip` 异步加载横滑遮罩立即激活、`[P1-3]` 暗态禁用主按钮降饱和、`[P2-2]` 暗态空态 SVG 插图柔和融合。
  3. **第 2 轮残余终修**：`9ff9055`（主工作树合流提交 `be28303`，仅改 `src/DesktopApp.tsx`、`src/desktop.css`）
     - 清零暗色 `/history/:id` 折叠线以下按钮/证据卡/标签与 `/analytics` 分数段卡 `.analytics-band-chip` 白底白字；
     - 暗态自动保存 Toast（含 `solid` 降级态）统一为深翡翠底 + 亮翠绿字；
     - 穿底模式下顶/底 `ScrollEdgeVeil` 置 `active={true}` 实现 0 帧延迟恒定外缝封边；
     - 补齐暗态 4 色强调色 `--desktop-green-soft` 与「按题归档导引」胶囊暗态柔底。
- **构建与测试实证（Exit Code 0）**：每轮合流后均跑通 `npm run build` 与 `npm test`（`117 passed | 6 skipped (123)`，`935 passed | 125 skipped (1060)`，0 失败）。

---

## 5. 阶段四：真机 Electron 视觉盲审与多轮打磨记录（FINAL PASS）

### 5.1 改造前真机视觉基线（Baseline Audit — `visual-auditor` `#10` & `ia-auditor` `#9` 实证闭环）
- **负责人**：`visual-auditor`（真机 Electron 实拍） / `ia-auditor`（源码 DOM 与架构审计）
- **采集状态**：`[DONE]`（2026-11-28，隐藏 Electron 会话 `--session lg-baseline`，只读数据副本 `C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\inspect-data`，21 张 PNG 逐张盲审完毕且会话已 `stop`）
- **实证资产绝对路径**：
  - 巡检输出目录：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\ui-inspection\lg-baseline\2026-11-28T11-42-27-929Z`
  - 全量 DOM 指标 JSON：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\ui-inspection\lg-baseline\2026-11-28T11-42-27-929Z\baseline-audit-metrics.json`
  - 代表性基线对比图：`C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\baseline-{dashboard,history,history-detail,analytics-large,settings}-std.png`
- **基线检出 6 项核心痛点**：三重 `backdrop-filter: blur(20px)` 伪玻璃与静态蓝斑污渍、垂直/水平滚动硬刀切、`1180×720` 垂直视口压缩（`/` 占 `33.1%`、`/history/:id` 暗井仅 `333px`）、暗色模式空白 + `teacherUiTokens` 内联锁死、`z-index` 割裂与顶栏内嵌 Popover 嵌套风险。

### 5.2 第 1 轮真机盲审（Round 1 — `lg-r1`，`#17`：驳回精修）
- **巡检目录**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\ui-inspection\lg-r1\2026-11-28T12-14-37-421Z`
- **指标 JSON**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\ui-inspection\lg-r1\2026-11-28T12-14-37-421Z\r1-audit-metrics.json`
- **实拍规模与判定**：31 张合成 PNG 逐张 `read_file` 盲审；底层硬门禁首轮即达标（`nested=0, overlap=0, opt=1, ovf=0, doc=0`，`/analytics` 30 步滚动均值 `0.06ms`，`/history/:id` 原卷暗井 `+44px`），但检出 **4 项 P0**（暗色 `/analytics`、`/models` 与多页白底白字、`/models` 滚动页头压盖）+ **3 项 P1**（0–8px 外缝漏字、`.analytics-cohort-strip` 异步未激活水平羽化、暗态禁用主按钮过高饱和）+ **2 项 P2** → **驳回进入第 1 轮双路精修**。

### 5.3 第 2 轮真机复审（Round 2 — `lg-r2`，`#22`：剩余 3 处残余快速终修）
- **巡检目录**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\ui-inspection\lg-r2\2026-11-28T12-35-07-520Z`
- **指标 JSON**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\ui-inspection\lg-r2\2026-11-28T12-35-07-520Z\r2-audit-metrics.json`
- **实拍规模与判定**：22 张合成 PNG 逐张盲审；`glass-architect` 100% 过关，第 1 轮全部主项销项（暗色 `/analytics` 公式对比度 **15.95:1**、`/models` `whiteInDark=0`、`/settings` 纯色降级 `mat=solid, bf=0, opt=0`、`/history` 横滑羽化生效、30 步滚动均值 **`0.03ms`**）；仅检出最后 **3 处细微残余**（`/history/:id` 折线以下 + `/analytics` 分数段条白底白字、暗态自动保存 Toast 白胶囊、快速滚动 `rAF` 间隙 0–8px 顶边残字）+ 1 项 P2 胶囊 → **驳回进入 2 分钟快速终修**。

### 5.4 第 3 轮真机终审（Round 3 — `lg-r3`，`#25`：✅ FINAL PASS）
- **巡检目录**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\ui-inspection\lg-r3\2026-11-28T12-45-34-485Z`
- **指标 JSON**：`C:\Users\Yumemizuki\.t3\worktrees\改卷系统\feat-liquid-glass-desig-314f73fd4f7d437e\tmp\ui-inspection\lg-r3\2026-11-28T12-45-34-485Z\r3-audit-metrics.json`
- **代表性终审全窗截图绝对路径**：
  - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\final-dark-history-scrolled-std.png`
  - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\final-dark-history-detail-bottom-std.png`
  - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\final-dark-analytics-bands-std.png`
  - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\final-dark-templates-std.png`
  - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\final-dark-solid-toast-std.png`
  - `C:\Users\Yumemizuki\.t3\userdata\providers\antigravity\27cf404822e3c79eee6d4f547cac955e3a4c9a96ed1b72c6db2de26c559deae3\antigravity-acp\brain\6b20a069-9b91-486f-bf8d-e8578ccd63bb\final-dark-1180-dashboard.png`
- **六道硬性真机门禁终审结论（15 张终审 PNG / 改造后累计 68 张实拍，全部 `read_file` 盲审，会话已 `stop` 释放）**：

| 门禁项 | 终审实测指标 | 结论 |
|---|---|---|
| 1. 真实穿底滚动 & 零伪玻璃 | `<main>` `backdrop-filter = none`；0–10px 外缝恒定实色封边（`topVeil=true/1`）+ 双向 `ScrollEdgeVeil` 羽化 | **PASS** |
| 2. 零玻璃叠玻璃 & 光学预算 | 全改造 68 张实拍严格 `nested = 0, overlap = 0`；同屏光学折射面 `opt ≤ 2`（上限 4） | **PASS** |
| 3. L1 清晰度 & WCAG 对比度 | KaTeX 物理公式 **15.95:1–16.79:1**、主标题 **16.36:1–17.85:1**、按钮与 Toast **10.28:1–14.36:1**，暗态主路由 `whiteUI = 0` | **PASS** |
| 4. `1180×720` 零溢出 & 视口优化 | `1440×900` 与 `1180×720` 均 `ovf = 0, doc = 0`；`/history/:id` 原卷暗井 `+44px`（`333px → 377px`） | **PASS** |
| 5. 明/暗双态 + 纯色降级 + 防穿模 | Light / Dark 一键热切、`solid` 降级 `bf = 0, opt = 0`；诊断 Popover 与 `Ctrl+K` 自动隐藏原生 `WebContentsView` 零穿模 | **PASS** |
| 6. 教师 UX 四道红线 & 流畅度 | 零新增机器黑话与公式错乱；`/analytics` 30 步滚动均值 `0.03–0.06ms`（p95 `0.1–0.2ms`），切卷平稳流畅 | **PASS** |

- **非阻塞 P2 后续迭代备忘**（不阻塞本次交付）：`/history/:id` 默认折叠的开发者原始审计手风琴（旧 Web 端 `grading-reliability-metrics` / `decision-reference-card`）及 `/analytics` 跨蜂群红线只读区 `.pds-root` 仿真画布与极少数折线外徽章可在后续迭代按需补齐暗态细化。

---

## 6. 结项声明
- **最终状态**：**`FINAL PASS · READY TO MERGE`**（2026-11-28）
- **跨项目复用验证**：`src/design-system/*` 已通过 `contrastAndTokens.test.ts` 零衡准业务词汇守门测试，可直接按规范第 11.2 节覆写 6 组 Preset Token 迁移复用至 Cloudstay。
