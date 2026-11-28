# Liquid Glass 设计语言规范书（EquiGrade × Cloudstay 通用基线）

> **版本**：`v1.0.0` · **定位**：可跨 **衡准（EquiGrade）** 与 **Cloudstay** 复用的桌面端 / Web 液态玻璃设计语言单一事实来源（Single Source of Truth, SSOT）  
> **目标运行时**：Electron `43.3.0`（Chromium Blink + Skia GPU 合成器）/ 现代 Chromium 浏览器（含非 Chromium 优雅降级路径）  
> **美学定位**：**精密光学仪器 × 现代液态玻璃浮层（Precision Optical Instrument × Liquid Glass Chrome）**  
> **上游权威实证来源**：Apple Liquid Glass Technology Overview & HIG Materials（2025/2026）、`Kyant0/AndroidLiquidGlass`（`kmp` 分支 AGSL/Skia 源码实测）、`kube.io` Snell 物理折射 SVG 位移场论文、`topinspo.design` 85 项设计词表（含 30 项 `feel=new` 词条）、衡准主仓《三套原创设计方向定型说明》与《棱镜设计系统白皮书》。

---

## 目录

1. [设计哲学与核心红线（Non-Negotiable Rules）](#1-设计哲学与核心红线non-negotiable-rules)
2. [Apple Liquid Glass 规范体系精要](#2-apple-liquid-glass-规范体系精要)
3. [光学物理模型与 Electron 43 / Chromium 架构选型](#3-光学物理模型与-electron-43--chromium-架构选型)
4. [三层空间信息架构模型（L0 / L1 / L2）](#4-三层空间信息架构模型l0--l1--l2)
5. [精准设计语言词表与“反 AI 模具味”清单](#5-精准设计语言词表与反-ai-模具味清单)
6. [明暗双态 Design Tokens 完整命名表（`--lg-*`）](#6-明暗双态-design-tokens-完整命名表--lg-)
7. [WCAG 2.1 对比度实证基线](#7-wcag-21-对比度实证基线)
8. [Scroll Edge Effects 滚动穿底融合与 Electron 视口边界](#8-scroll-edge-effects-滚动穿底融合与-electron-视口边界)
9. [原语组件家族与编程级防“玻璃叠玻璃”守卫契约](#9-原语组件家族与编程级防玻璃叠玻璃守卫契约)
10. [无障碍与系统偏好优雅降级矩阵](#10-无障碍与系统偏好优雅降级矩阵)
11. [衡准（EquiGrade）美学融合与 Cloudstay 跨项目复用契约](#11-衡准equigrade美学融合与-cloudstay-跨项目复用契约)

---

## 1. 设计哲学与核心红线（Non-Negotiable Rules）

液态玻璃（Liquid Glass）不是装饰性滤镜，而是**利用真实玻璃的光学折射、镜面边缘反射与环境色彩透传，在视觉空间中清晰区分“悬浮功能控制层”与“高对比核心内容层”的架构工具**。

### 1.1 五条硬性红线（任一违背即一票否决）

| 编号 | 红线规则 | 工程判定标准与根治方式 |
|---|---|---|
| **R1** | **彻底拒绝“AI 模具味”与廉价毛玻璃** | 严禁紫色渐变光斑、炫技霓虹描边、无意义的泛滥脉冲动画、以及仅套一层 `backdrop-filter: blur()` 糊脸的“伪毛玻璃”。玻璃必须具备物理光学四要素：**微折射/提亮（Vibrancy）+ 双层镜面边缘高光（Specular Rim）+ 1px 光学内描边 + 软分层阴影（Layered Shadow）**。 |
| **R2** | **绝对禁止在纯色死背景上糊玻璃** | 若悬浮控制层下方没有真实可滚动或可透出的内容（例如被硬切 Flex/Grid 隔离在纯色区域之上），**严禁使用玻璃材质**。必须通过穿底滚动容器（Pass-Through Scroll）与 `ScrollEdgeVeil` 让 L1 内容真实从 L2 玻璃下方流过，或在无法穿底的原生 OS 边界退回清晰高对比实面。 |
| **R3** | **绝对禁止“玻璃叠玻璃”（Glass-on-Glass Stacking）** | 玻璃容器内部的按钮、选中胶囊、列表项、输入框**严禁再次挂载 `backdrop-filter`**。内部激活态统一使用**高对比 Vibrancy 内衬控件（`GlassControl`）**。组件引擎必须通过 `GlassContext` 在代码层强制阻断嵌套玻璃并在开发/测试态告警。 |
| **R4** | **内容层绝对神圣，严禁玻璃化** | 底层画布与内容卡片（衡准的原卷暗井舞台、红框批改证据、KaTeX 公式卡片、得分树、学情表、打印报告；Cloudstay 的业务表格、代码/日志流与正文编辑器）**绝对禁止套用液态玻璃材质或绑定透明度滑块**，必须维持高对比、零扭曲、光学级清晰可读。 |
| **R5** | **60fps 性能预算与窄屏零溢出守恒** | 桌面端核心操作（记录切换、滚动、弹窗开启）锁定 60fps；标准桌面视口与 `1180×720` 最小窗口下横向溢出元素数为 `0`；所有动效与透明度偏好受无障碍媒体查询及宿主偏好开关严格约束。 |

---

## 2. Apple Liquid Glass 规范体系精要

本规范直接对齐 Apple 官方 *Liquid Glass Technology Overview*、*Adopting Liquid Glass*、*Applying Liquid Glass to Custom Views* 与 *HIG Materials*（2025/2026）：

### 2.1 三大设计支柱
1. **层次（Hierarchy）**：Liquid Glass 在内容层（Content Layer）之上构筑独立的功能/导航浮层（Functional & Navigation Layer），令主控工具触手可及的同时，内容可从浮层下方穿行透出，建立清晰的纵深秩序。
2. **和谐（Harmony）**：材质实时响应环境亮度、下方内容色彩与明暗系统外观；控件圆角与容器、窗口保持**同心圆角（Concentric Radius）**几何连续性。
3. **一致性（Consistency）**：在导航栏、工具条、可折叠侧轨、弹窗、Popover 与瞬态控件间使用统一的语义变体与交互物理模型，克制使用、绝不喧宾夺主。

### 2.2 材质双体系与变体语义
- **Liquid Glass（仅限 L2 功能/导航浮层）**：
  - **`regular`（默认主力变体）**：中等半透，自动模糊并调节背景亮度以保障前景文字与图标的可读性；适用于顶栏导航胶囊、悬浮工具栏、命令面板、弹窗、Popover、可折叠队列轨等一切承载文字的悬浮控制面。
  - **`clear`（高透媒体浮层变体）**：极高通透度、最低固有着色，**仅允许覆盖在视觉丰富的暗场媒体层之上**（如衡准的深钛原卷暗井舞台 `#141a26` 或高清答卷灯箱工具栏）。依据 Apple HIG：若下方内容偏亮，必须叠加 **35% 不透明度的暗色压暗层（Dimming Scrim）** 以保住文字对比度。
  - **`tinted`（强调态语义变体）**：在 `regular` 基础上引入低饱和主题色微染，用于主动作胶囊、关键状态确认条与瞬态高亮反馈，严禁过饱和糊色。
  - **`identity`（零玻璃直通态）**：在低透明无障碍模式、纯色模式或内容无法穿底时无闪烁退化为高对比实面。
- **Standard Materials（用于 L1 内容层内部细微区分）**：使用不透明或极高不透明度的实色纸面/微染底色与 `1px` Hairline 细线，**不使用 Liquid Glass**。唯一例外是内容层内的**瞬态交互控件**（如滑块拇指、开关拨钮），仅在用户按压/拖拽激活瞬间显现微弱玻璃高光质感。

### 2.3 四大光学与动态特性
1. **光学折射（Refraction / Lensing）**：光线穿过弯曲玻璃斜边时发生偏折汇聚，令边缘呈现真实晶体厚度感，同时保证控件中央文字区域清晰不糊。
2. **镜面高光（Specular Highlights）**：沿玻璃边缘法线方向形成定向光泽带，并随指针移动或按压产生克制的瞬态高光扫过反馈。
3. **环境提亮（Vibrancy）**：通过适度提升底层穿出色彩的饱和度与亮度平衡，配合四级文字对比阶梯（`label` / `secondaryLabel` / `tertiaryLabel` / `quaternaryLabel`，其中 `quaternary` 禁止用于薄透材质），确保前景符号在任意背景下清晰锐利。
4. **滚动边缘融合（Scroll Edge Effects）**：当内容向上/向下滚动穿入顶栏或底栏下方时，边界处通过柔和渐隐与遮罩过渡消解硬切线，避免文字在玻璃边缘被生硬腰斩。

---

## 3. 光学物理模型与 Electron 43 / Chromium 架构选型

### 3.1 `Kyant0/AndroidLiquidGlass`（`io.github.kyant0:backdrop`, `kmp` 分支）物理机制拆解

实地审查 `Kyant0/AndroidLiquidGlass` 源码（`Shaders.kt`、`Lens.kt`、`ColorFilter.kt`、`HighlightStyle.kt`），提炼出 5 项核心光学物理机制及面向 Electron/Chromium 的工程转译决策：

| 机制模块 | `AndroidLiquidGlass` 源码实证实现 | Electron 43 / Chromium 转译策略 |
|---|---|---|
| **圆角矩形 SDF 与梯度** | `sdRoundedRect` + `gradSdRoundedRect`，以 `gradRadius = min(radius * 1.5, min(halfSize.x, halfSize.y))` 计算平滑外法线梯度 | 直接用于离线预计算胶囊/圆角矩形的 2D 位移矢量场（`refractionMap.ts`），纯数学确定性函数、零 DOM 依赖、可单测 |
| **边缘透镜折射（Lens）** | **核心不变量**：`if (-sd >= refractionHeight) return content.eval(coord);`（内部平坦区位移恒为 0，零扭曲不糊字）；边缘采用 `circleMap(x) = 1 - sqrt(1 - x²)` 映射折射幅度，并支持 `depthEffect` 径向分量 | 结合 `kube.io` Snell–Descartes 定律（$n_1=1.0 \to n_2=1.5$）与 **Convex Squircle** 截面曲线 $y = \sqrt[4]{1-(1-x)^4}$，编码为 8-bit RGBA SVG `<feDisplacementMap>`（中心安全区严格 `R=128, G=128` 零位移） |
| **七频段色散（Chromatic Dispersion）** | `RoundedRectRefractionWithDispersionShaderString`：以四角权重 `chromaticAberration * (x*y)/(hx*hy)` 采样红橙黄绿青蓝紫 7 路纹理偏移 | **不采用 WebGL/Canvas 多路 DOM 抓帧**（会破坏 ClearType 亚像素字体且引发高显存拷贝）；改用极克制的双色相边缘光学微高光（白铂金顶光 + 极微弱底缘反光）呈现晶体棱边质感 |
| **亮度/对比度/饱和度矩阵（Vibrancy）** | `ColorFilter.kt` 采用 Rec.709 亮度系数 `(0.213, 0.715, 0.072)` 构建 4×5 `ColorMatrix(brightness, contrast, saturation)`，默认 `VibrantColorFilter` 设 `saturation = 1.5f` | 直接映射至 Chromium GPU 合成器原生指令 `backdrop-filter: blur(...) saturate(140%–165%) brightness(...) contrast(...)`，零主线程开销 |
| **定向/环境镜面边缘高光（Highlight）** | `DefaultHighlightShaderString`（默认入射角 `45°`，`pow(abs(dot(grad, normal)), falloff)`，`BlendMode.Plus` `alpha=0.5`）与 `AmbientHighlightShaderString`（`alpha=0.38`） | 使用双层纯 CSS 光学描边（`::before` 定向线性/锥形渐变边框遮罩 + `box-shadow: inset` 顶部 1px 高光唇边）+ 可选 `requestAnimationFrame` 节流 CSS 变量指针微光层 |

### 3.2 Web / Chromium / Electron 43.3.0 实现方案横向对比

| 方案路径 | 物理真实度 | 60fps 稳定性 | 文本锐度与 DOM 兼容性 | 结论 |
|---|---|---|---|---|
| **A. 纯 CSS `backdrop-filter: blur()`** | 低（廉价毛玻璃，无棱边折射与镜面层次） | 极高 | 极佳 | **否决**（禁止单独使用） |
| **B. SVG `<feDisplacementMap>` + `backdrop-filter: url(#...)`** | 高（Chromium 独占支持 SVG 滤镜作用于背景层，可精确还原 Snell+Squircle 边缘折射） | 中高（**若动态改尺寸/高频改 `<feImage>` 会触发纹理重建卡顿**；大面积多实例时 GPU 填充率压力明显） | 极佳（前提：中心文字安全区 `R=128, G=128` 零位移） | **限量采用（Tier A 紧凑胶囊专用）** |
| **C. GPU Vibrancy 快路径（多层 CSS 光学内反射 + 定向镜面高光 + 精确饱和/亮度调谐）** | 中高（无真实像素弯折，但具备清晰光学纵深、双层棱边反光与零闪烁丝滑感） | 极高（全程留在 Chromium Compositor 线程） | 极佳 | **主力采用（Tier B 大面积浮层）** |
| **D. WebGL / Canvas 2D 实时背景抓帧着色器** | 极高 | 低（无法零拷贝采样活体 DOM / KaTeX / Electron `WebContentsView`，双倍光栅化 + VRAM 抖动） | 差（易引发字体发虚、光标与滚轮不同步） | **明确舍弃** |

### 3.3 推荐架构：双层混合光学引擎（Hybrid Optical Engine）与 60fps 性能预算

结合 Electron `43.3.0`（Chromium Blink + Skia 合成器）特性，本规范确立 **Tier A + Tier B 双层混合光学架构**：

1. **Tier A — 光学透镜快槽（`refraction="optical"`）**：
   - **技术链路**：`backdrop-filter: url(#lg-refract-<key>) blur(var(--lg-blur-optical)) saturate(var(--lg-saturate-optical))` + 双层 CSS 镜面边缘高光。
   - **Snell + Convex Squircle 数学契约**：
     - 折射率 $n_1 = 1.0$（空气），$n_2 = 1.5$（光学玻璃）；
     - 斜边高度函数 $h(x) = \sqrt[4]{1 - (1 - x)^4}$（$x \in [0, 1]$，从外缘至斜边内界）；
     - 平坦中心安全区（距边界 $> \text{bezelWidth}$）：输出严格中性值 `(R=128, G=128, B=128, A=255)`，保证中心位移为 `0px`、**绝对不糊字**；
     - 8-bit 通道编码：$R = \mathrm{round}(128 + v_x \cdot 127)$，$G = \mathrm{round}(128 + v_y \cdot 127)$，`<feDisplacementMap scale={maxDisplacementPx} xChannelSelector="R" yChannelSelector="G" />`（`maxDisplacementPx` 限制在 `6–14px` 克制区间）。
   - **并发与缓存硬预算**：
     - 由单例 `GlassFilterRegistry` 统一管理 `<svg><defs>`，位移图按 `(shape, bevel, radiusBucket)` 静态预生成并 LRU 缓存；**严禁在指针移动或滚动帧中重建 `<feImage>`**；
     - 同屏并发光学透镜实例硬上限 **`maxOpticalSurfaces = 4`**，且仅限**紧凑胶囊 / 悬浮工具条 / 自动保存药丸**（单表面面积上限建议 $\le 120{,}000\text{ px}^2$ 或条带高度 $\le 56\text{px}$）；超额实例自动无感降级至 Tier B；
     - 容器形变/进出场动画优先使用 `transform` / `opacity`，避免动画 `width` / `height` 导致位移图频繁失效。

2. **Tier B — GPU 合成器提亮快路径（`refraction="vibrancy"`）**：
   - **技术链路**：`backdrop-filter: blur(var(--lg-blur-regular)) saturate(var(--lg-saturate-regular)) brightness(var(--lg-brightness-regular))` + 双层定向镜面高光（`::before` 45° 定向渐隐边缘描边 + `inset 0 1px 0` 顶棱高光）+ 柔和三层阴影（`Layered Shadow`）+ 可选指针微光层（`::after` 通过 `rAF` 节流写入 `--lg-pointer-x` / `--lg-pointer-y`，零 React 重渲染）。
   - **适用组件**：可折叠队列轨（`GlassSheet` 侧轨）、命令面板、模态对话框、Popover 菜单、大尺寸抽屉浮层。

3. **Electron Windows 原生窗口材质分工边界**：
   - `electron/main.ts` 的 `setBackgroundMaterial("mica" | "acrylic" | "none")`（Win11 $\ge 22621$）负责**窗口级 L0 环境底色材质**；
   - `src/design-system/*` 的 Liquid Glass 负责**应用内 L2 悬浮控制层相对于 L1 滚动内容的光学分离**；
   - 当用户将外观材质切为 `data-material="solid"` 时，L2 同步自动退化为高对比不透明实面（`identity` 态），保证偏好语义完全一致。

---

## 4. 三层空间信息架构模型（L0 / L1 / L2）

所有采用本规范的桌面端与 Web 应用，DOM 与视觉层次必须严格划分为以下三层，**严禁跨层混用材质**：

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ L2 · 悬浮液态玻璃控制层 (Floating Liquid Glass Chrome · z: 20–200)       │
│  • 顶部悬浮导航胶囊 (GlassNavBar) / 底部悬浮遥测条 (GlassToolbar)         │
│  • 工作台紧凑控制条 / 批量操作底部悬浮胶囊 / 自动保存药丸                  │
│  • 可折叠队列轨 (GlassSheet) / 命令面板 (Ctrl+K) / 弹窗 & Popover        │
│  • 瞬态激活交互控件 (滑块拇指、分段选中胶囊内衬 GlassControl)              │
│  ✦ 唯一允许使用 Liquid Glass 的层 · 内部严禁二次叠加 backdrop-filter      │
├─────────────────────────────────────────────────────────────────────────┤
│   ↕ Scroll Edge Effects（内容真实穿底流过 + 柔和边缘渐隐，杜绝硬截断）     │
├─────────────────────────────────────────────────────────────────────────┤
│ L1 · 高对比清晰内容层 (Sacred High-Contrast Content · z: 1–10)           │
│  • 衡准：深钛原卷暗井舞台 (#141a26)、纯白原卷与红框批改证据、KaTeX 公式卡  │
│         得分树与复核判据、历史账本表格、学情图表与打印报告                │
│  • Cloudstay：核心数据表格、正文编辑器、代码/日志流、图表工作区            │
│  ✦ 绝对神圣不可玻璃化 · 严禁模糊/半透/折射 · 固定高对比实面纸张或光学暗井  │
├─────────────────────────────────────────────────────────────────────────┤
│ L0 · 底层画布与窗口环境基底 (Ambient Canvas · z: 0)                      │
│  • 亮态：铂金珠光钛冷灰基底 (#eef2f9)                                    │
│  • 暗态：黑曜石深空光学基底 (#090c12)                                    │
│  ✦ 取消虚假高饱和装饰紫斑，保持极低噪点与精密仪器冷静感                   │
└─────────────────────────────────────────────────────────────────────────┘
```

### 4.1 层级 z-index 秩序表（与现有系统对齐）
| 层级语义 | Token | z-index 值 | 所属空间层 |
|---|---|---|---|
| 画布与背景基底 | `--lg-z-canvas` | `0` | L0 |
| 核心内容与暗井舞台 | `--lg-z-content` | `1` | L1 |
| 内容区粘性子标头 / 局部遮罩 | `--lg-z-sticky` | `10` | L1 / 过渡 |
| 滚动边缘渐隐纱幕（`ScrollEdgeVeil`） | `--lg-z-edge-veil` | `18` | L2 边界 |
| 悬浮导航胶囊 / 悬浮工具条 / 可折叠队列轨 | `--lg-z-chrome` | `30` | L2 |
| 锚定弹出层（`GlassPopover` / 下拉菜单） | `--lg-z-popover` | `60` | L2 |
| 模态压暗纱幕与居中对话框 / 命令面板（`GlassSheet`） | `--lg-z-modal` | `120` | L2 |
| 全屏原卷灯箱工具条 | `--lg-z-lightbox` | `200` | L2（Clear） |
| 非侵入轻量气泡通知（Toast） | `--lg-z-toast` | `300` | L2 |

---

## 5. 精准设计语言词表与“反 AI 模具味”清单

基于对 `https://topinspo.design/vocabulary?feel=new` 全部 85 项词条（含 30 项新增 `feel=new` 词条）的实地提取与筛选，确立适用于「精密光学仪器 × 现代液态玻璃浮层」的**工程沟通标准词表**。团队评审、PRD 与组件实现须使用精确术语，拒绝“高大上 / 更现代 / 炫酷毛玻璃”等模糊形容词。

### 5.1 核心设计词表（按工程维度归类）

| 维度 | 精准术语（Topinspo 实证词条） | 工程定义与衡准 / Cloudstay 落地规则 |
|---|---|---|
| **空间与排版** | **Key-Value Alignment** (`NEW`) | 标签与数值采用双列对齐（如考生号、分值、SHA 锁），禁止用行内冒号糊成一团。 |
| | **Divider vs. Space** | 优先用间距（`Proximity` / `Gap`）分组，仅在间距不足以分隔高密度信息时使用 `1px` 细线。 |
| | **Bottom-Aligned CTA** (`NEW`) | 并排卡片内无论说明文字长短，底部主操作按钮一律锁齐同一基线。 |
| | **Tabular Numbers** | 所有分值、计数、耗时、百分比、版本号强制 `font-variant-numeric: tabular-nums`（`tnum`），杜绝实时更新抖动。 |
| | **Baseline Alignment** | 混排大号数字与小号单位（如 `16.0 / 20 分`）共享文字基线，防止小标签悬浮漂移。 |
| | **Shortcut Hint** (`NEW`) | 快捷键（`Space`、`Ctrl+K`、`J/K`、`R`）以低饱和等宽键帽右对齐，严禁混入主按钮文字中间。 |
| | **Middle Truncation** (`NEW`) | 长哈希（`sha256`）与超长文件名中间省略（`0803...5a2e`），同时保留前缀与末端识别码。 |
| | **Inline Code** (`NEW`) | 技术标识符、路由、模型 ID、参数名采用紧凑等宽浅染胶囊，在正文中清晰可辨。 |
| **色彩与状态** | **Status Dot** (`NEW`) | 使用 `6px` 语义色实心圆点 + 平静中性文字，替代刺眼的高饱和整块彩色药丸。 |
| | **Tint & Shade** | 浅染表面 + 同色相深色文字（低噪、高可读），拒绝大面积纯色高饱和填满。 |
| | **Disabled State** (`NEW`) | 不可用控件压平为哑光弱对比平面、零投影、零悬浮玻璃质感，绝不产生“可点击错觉”。 |
| | **Destructive Action** (`NEW`) | 不可逆危险操作（删除模板、清空记录）隔离在分割线后并采用克制深绯红（`--lg-danger`），防误触。 |
| **形状与几何** | **Concentric Radius** | 嵌套圆角满足 $R_{\text{inner}} = \max(4\text{px}, R_{\text{outer}} - \text{padding})$，保证胶囊内衬与外框光学同心。 |
| | **Hairline Border** | 使用极细低对比 `1px` 光学边线勾勒轮廓，彻底杜绝 `2px` 粗黑框与廉价重描边。 |
| | **Anti Nested Cards** | 严禁“卡片套卡片再套卡片”，每多一层边框与投影都会损失空间与清晰度。 |
| | **Icon Container** (`NEW`) | 列表异形图标收入统一尺寸的柔染圆角方格，形成稳固齐整的左侧视觉基准线。 |
| | **Badge Counter** (`NEW`) | 计数徽标上限 `99+`，计数为 `0` 时隐藏，保持导航清爽可扫视。 |
| **纵深与浮层** | **Edge Fade** | 滚动边界使用柔和梯度遮罩（`ScrollEdgeVeil`），消灭文字在顶/底栏边缘的生硬腰斩。 |
| | **Sticky Header** | 仅在内容真正滚入吸顶栏下方后激活细微底部边线与下投阴影（由 `useScrollEdgeState` 驱动）。 |
| | **Floating Bar** (`NEW`) | 多选/批量操作时于底部居中升起紧凑液态玻璃悬浮条，贴近内容且不挤占顶栏。 |
| | **Layered Shadow** | 使用 2–3 层低透明度扩散阴影叠加，模拟自然悬浮纵深，杜绝单层脏灰黑影。 |
| | **Scrim** | 模态弹窗后方叠加轻柔半透压暗层，收敛视觉焦点于前景操作面。 |
| **克制动效** | **Spring** / **Press State** | 物理阻尼回弹与即时按压微缩反馈（`scale(0.975)`），时长严格控制在 `120–240ms`。 |
| | **Origin-Aware Motion** | Popover / 菜单从触发控件锚点展开，建立清晰因果空间关系。 |
| | **Loading Button** (`NEW`) | 异步提交时锁定按钮宽度，原位切换居中微加载指示器，杜绝相邻控件水平跳动。 |
| | **Exit Motion** (`NEW`) | 条目移除时先柔和淡出滑离，再平滑合拢邻行，消除瞬间跳变。 |
| | **Hover Reveal** (`NEW`) | 表格/队列行次级动作静息隐藏，仅在悬停当前行时平滑浮现，降低视觉噪音。 |
| **交互与 AI 模式** | **Tabs vs. Segmented** | Tabs 用于切换独立页面/模块；分段控制器（Segmented Control）仅用于切换同一数据的不同视图。 |
| | **Popover vs. Tooltip** | Tooltip 仅作纯文本解释；凡包含可点击控件的一律升级为 Popover。 |
| | **Modal vs. Drawer** | Modal 用于必须阻断全屏的确认/命令面板；Drawer/侧轨保留主视口可见性（如伴侣队列轨）。 |
| | **Secret Field** (`NEW`) | API Key / 密钥默认等宽掩码紧凑条展示，内联切换明文与复制按钮。 |
| | **Thinking Disclosure** / **Citation Pill** / **Approval Gate** / **Structured Output** (`NEW`) | AI 推理链折叠为可展开证据行；判分依据以编号引用胶囊直连原卷切片；高危外发/提交动作采用结构化确认卡，绝不输出啰嗦闲聊废话。 |

### 5.2 “反 AI 模具味（Anti-AI-Slop）”负面清单

以下模式在衡准与 Cloudstay 中**全面禁用**：
- ❌ 紫色 / 霓虹粉紫渐变背景、渐变发光描边卡片、赛博朋克网格光晕；
- ❌ 把整个内容区卡片、表格、公式区全部半透明毛玻璃化；
- ❌ 纯色背景上方挂 `backdrop-filter: blur(20px)` 却没有任何内容可以滚到下面；
- ❌ 玻璃顶栏里再嵌一层 `backdrop-filter` 玻璃按钮/弹窗（Glass-on-Glass）；
- ❌ 满屏呼吸脉冲光环、持续晃动的图标、超过 `350ms` 的拖沓入场动画；
- ❌ 巨型营销式 Hero 标题、无信息量的 Emoji 装饰徽章、过度圆润的 `28px+` 玩具感卡片圆角；
- ❌ 全饱和彩色状态大药丸堆满表格（应改用 `Status Dot` + 柔和 `Tint & Shade`）。

---

## 6. 明暗双态 Design Tokens 完整命名表（`--lg-*`）

### 6.1 主题挂载契约
- **默认主题（Light · Platinum Pearl 铂金珠光钛）**：`:root`、`:root[data-theme="light"]`、`.desktop-shell[data-theme="light"]`；
- **暗室主题（Dark · Obsidian Champagne 黑曜石香槟金）**：`:root[data-theme="dark"]`、`.desktop-shell[data-theme="dark"]`；当 `data-theme="system"` 时，通过 `@media (prefers-color-scheme: dark)` 自动映射暗态；
- **双挂载与防内联锁死铁律**：
  1. 应用壳层必须将 `data-theme` **同步挂载在 `document.documentElement` 与 `.desktop-shell` 上**，确保 Portal 至 `document.body` 的模态框、灯箱与命令面板无遗漏继承明/暗双态 Token；
  2. **严禁通过 DOM 内联 `style={{ '--xxx-text': '#...' }}` 硬编码浅色语义色**（如既有 `teacherUiTokens` 内联覆盖会以更高优先级锁死所有 `[data-theme="dark"]` 样式表规则）；所有颜色类 Token 必须由 CSS 变量按 `[data-theme]` 统一接管；
  3. Electron 主进程创建窗口及切换主题时，需保持窗口底色（`backgroundColor` / `nativeTheme`）与 `--lg-canvas-bg` 一致，防止冷启动或暗色切换出现闪白；
  4. **L0 画布净度红线**：废除静态高饱和多色径向伪光斑（`::after` 中造成空白态蓝色污渍的装饰斑块），L0 仅允许极微弱（透明度 $\le 0.05$）的光学环境过渡，玻璃层次完全依靠 L1 真实内容穿底呈现。

### 6.2 L0 画布与 L1 受保护内容层 Token 表

| Token 名称 | Light（Platinum Pearl） | Dark（Obsidian Champagne） | 语义用途 |
|---|---|---|---|
| `--lg-canvas-bg` | `#eef2f9` | `#090c12` | L0 应用主画布底色 |
| `--lg-canvas-ambient-1` | `rgba(59, 91, 219, 0.055)` | `rgba(116, 143, 252, 0.075)` | L0 极克制顶部冷光环境微渐变（非装饰紫斑） |
| `--lg-canvas-ambient-2` | `rgba(183, 121, 31, 0.035)` | `rgba(229, 184, 105, 0.055)` | L0 极克制次级暖金微环境层次 |
| `--lg-content-surface` | `#ffffff` | `#121722` | L1 核心内容卡片 / 表格 / 表单实面（严禁透明） |
| `--lg-content-surface-subtle` | `#f6f8fc` | `#171e2c` | L1 次级分组底色 / 表头 / 斑马纹 |
| `--lg-content-surface-elevated` | `#ffffff` | `#1b2333` | L1 选中卡片 / 嵌套结构高对比底色 |
| `--lg-content-border` | `rgba(15, 23, 42, 0.09)` | `rgba(226, 232, 240, 0.10)` | L1 `1px` Hairline 常规细边线 |
| `--lg-content-border-strong` | `rgba(15, 23, 42, 0.16)` | `rgba(226, 232, 240, 0.18)` | L1 强调轮廓 / 输入框静态边框 |
| `--lg-optical-well-bg` | `#141a26` | `#0b0f17` | L1 深钛原卷暗井舞台（恒定深色托举纯白答卷） |
| `--lg-ink-primary` | `#0f172a` | `#f1f5f9` | 主标题、正文、关键分值（`label` 级） |
| `--lg-ink-secondary` | `#475569` | `#b6c2d4` | 次级说明、辅助标签（`secondaryLabel` 级） |
| `--lg-ink-muted` | `#55637a` | `#8b9bb4` | 时间戳、元信息（`tertiaryLabel` 级） |
| `--lg-ink-disabled` | `#94a3b8` | `#55637a` | 禁用态文字（`quaternary` 仅限非交互禁用） |
| `--lg-accent` | `#3b5bdb` | `#748ffc` | 主品牌交互色（皇家蓝宝石） |
| `--lg-accent-hover` | `#2b4acb` | `#91a7ff` | 主交互悬停态 |
| `--lg-accent-ink` | `#2b4acb` | `#91a7ff` | 玻璃面上的主色可读文字 |
| `--lg-accent-soft` | `rgba(59, 91, 219, 0.11)` | `rgba(116, 143, 252, 0.16)` | 主色柔染内衬底 |
| `--lg-success` | `#087f5b` | `#20c997` | 通过 / 满分 / 已连接（精密翡翠绿） |
| `--lg-warning` | `#8a5a12` | `#e5b869` | 待复核 / 预警（拉丝香槟金） |
| `--lg-danger` | `#b42330` | `#ff6b78` | 扣分 / 阻断 / 破坏性操作（克制深绯红） |

### 6.3 L2 悬浮液态玻璃控制层光学 Token 表

| Token 名称 | Light（Platinum Pearl） | Dark（Obsidian Champagne） | 语义用途 |
|---|---|---|---|
| `--lg-glass-regular-bg` | `rgba(246, 249, 254, 0.78)` | `rgba(20, 27, 40, 0.76)` | `regular` 玻璃主体半透基色 |
| `--lg-glass-regular-bg-hover` | `rgba(250, 252, 255, 0.85)` | `rgba(28, 37, 54, 0.82)` | `regular` 玻璃悬停微提亮基色 |
| `--lg-glass-clear-bg` | `rgba(24, 32, 48, 0.42)` | `rgba(18, 24, 38, 0.42)` | `clear` 高透玻璃（专供暗井舞台 / 灯箱浮层） |
| `--lg-glass-clear-scrim` | `rgba(9, 12, 18, 0.35)` | `rgba(9, 12, 18, 0.35)` | `clear` 覆于亮色媒体上时的 35% 压暗保护层 |
| `--lg-glass-clear-ink` | `#f8fafc` | `#f8fafc` | `clear` 变体前景高对比文字 |
| `--lg-glass-tinted-bg` | `rgba(235, 241, 255, 0.80)` | `rgba(34, 46, 74, 0.78)` | `tinted` 语义强调玻璃面 |
| `--lg-glass-sheet-bg` | `rgba(248, 250, 254, 0.84)` | `rgba(18, 24, 36, 0.84)` | `GlassSheet` 大面积弹窗 / 队列轨 / 命令面板基色 |
| `--lg-glass-blur-optical` | `12px` | `14px` | Tier A 光学透镜胶囊模糊半径（配合位移折射） |
| `--lg-glass-blur-regular` | `18px` | `20px` | Tier B 标准液态玻璃模糊半径 |
| `--lg-glass-blur-sheet` | `22px` | `24px` | 大面积悬浮面板模糊半径 |
| `--lg-glass-blur-clear` | `10px` | `12px` | `clear` 变体轻模糊（保底层画面细节） |
| `--lg-glass-saturate` | `145%` | `155%` | Vibrancy 色彩饱和度增强（对齐 `Kyant0` `1.5x` 区间） |
| `--lg-glass-brightness` | `1.03` | `1.06` | 玻璃层微提亮因子 |
| `--lg-glass-rim-outer` | `rgba(15, 23, 42, 0.10)` | `rgba(241, 245, 249, 0.18)` | 外轮廓 1px 精密玻璃边线（经 R1 真机暗态实测校准） |
| `--lg-glass-rim-specular-top` | `rgba(255, 255, 255, 0.92)` | `rgba(255, 255, 255, 0.34)` | 顶部 1px 镜面内反射主高光 |
| `--lg-glass-rim-specular-bottom` | `rgba(255, 255, 255, 0.42)` | `rgba(229, 184, 105, 0.18)` | 底缘二次折射微反光 |
| `--lg-glass-rim-gradient` | `linear-gradient(135deg, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.28) 42%, rgba(59,91,219,0.14) 100%)` | `linear-gradient(135deg, rgba(255,255,255,0.38) 0%, rgba(255,255,255,0.08) 44%, rgba(229,184,105,0.24) 100%)` | 45° 定向镜面折射边缘渐变遮罩 |
| `--lg-glass-sheen-color` | `rgba(255, 255, 255, 0.42)` | `rgba(229, 184, 105, 0.14)` | 指针跟随微光径向光泽色（低频克制） |
| `--lg-glass-sheen-radius` | `160px` | `180px` | 指针微光扩散半径 |
| `--lg-glass-shadow-float` | `0 4px 16px rgba(15,23,42,0.06), 0 1px 3px rgba(15,23,42,0.05)` | `0 8px 24px rgba(0,0,0,0.42), 0 1px 3px rgba(0,0,0,0.32)` | `elevation="float"` / `chrome` 软分层投影 |
| `--lg-glass-shadow-overlay` | `0 18px 44px rgba(15,23,42,0.14), 0 4px 12px rgba(15,23,42,0.06)` | `0 24px 56px rgba(0,0,0,0.62), 0 4px 14px rgba(0,0,0,0.40)` | `elevation="overlay"` 弹窗 / 命令面板纵深投影 |
| `--lg-glass-scrim` | `rgba(15, 23, 42, 0.28)` | `rgba(4, 7, 12, 0.56)` | 模态弹窗全屏压暗纱幕 |

### 6.4 玻璃内衬控件（`GlassControl`）、圆角、安全距与动效 Token 表

| Token 名称 | Light | Dark | 语义用途 |
|---|---|---|---|
| `--lg-control-bg` | `transparent` | `transparent` | 玻璃内部控件静息态（零多余底框） |
| `--lg-control-bg-hover` | `rgba(15, 23, 42, 0.055)` | `rgba(241, 245, 249, 0.08)` | 玻璃内控件悬停 Vibrancy 底 |
| `--lg-control-bg-active` | `rgba(255, 255, 255, 0.88)` | `rgba(241, 245, 249, 0.14)` | 玻璃内选中胶囊清晰高对比内衬（无 `backdrop-filter`） |
| `--lg-control-border-active` | `rgba(15, 23, 42, 0.10)` | `rgba(241, 245, 249, 0.18)` | 选中内衬 1px 光学描边 |
| `--lg-control-shadow-active` | `0 1px 3px rgba(15,23,42,0.08), inset 0 1px 0 rgba(255,255,255,0.95)` | `0 1px 4px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.16)` | 选中内衬微隆起质感 |
| `--lg-radius-capsule` | `999px` | `999px` | 药丸 / 胶囊型悬浮控件 |
| `--lg-radius-toolbar` | `14px` | `14px` | 顶部悬浮导航条 / 工具栏外圆角 |
| `--lg-radius-control` | `10px` | `10px` | 内衬控件同心圆角（`14px - 4px`） |
| `--lg-radius-sheet` | `16px` | `16px` | 模态框 / 命令面板 / 可折叠侧轨圆角 |
| `--lg-radius-popover` | `12px` | `12px` | 锚定 Popover / 下拉菜单圆角 |
| `--lg-chrome-top-offset` | `60px` | `60px` | 悬浮顶栏安全内边距（`46px` 胶囊 + `14px` 呼吸间隙） |
| `--lg-chrome-bottom-offset` | `42px` | `42px` | 悬浮底栏安全内边距（`30px` 遥测条 + `12px` 呼吸间隙） |
| `--lg-edge-veil-height` | `36px` | `36px` | `ScrollEdgeVeil` 滚动边缘渐隐总高度（经 R1/R2 真机校准） |
| `--lg-edge-veil-seal` | `10px` | `10px` | 贴窗口外边 `0–10px` 100% L0 画布实色封边带（零外缝漏字） |
| `--lg-ease-spring` | `cubic-bezier(0.16, 1, 0.3, 1)` | `cubic-bezier(0.16, 1, 0.3, 1)` | 浮层展开与胶囊切换物理阻尼曲线 |
| `--lg-ease-press` | `cubic-bezier(0.2, 0, 0, 1)` | `cubic-bezier(0.2, 0, 0, 1)` | 按压微触感即时响应曲线 |
| `--lg-duration-fast` | `120ms` | `120ms` | 悬停 / 按压 / 指针响应时长 |
| `--lg-duration-normal` | `180ms` | `180ms` | 分段切换 / Popover 进出场时长 |
| `--lg-duration-sheet` | `220ms` | `220ms` | 命令面板 / 侧轨抽屉平滑展开时长 |

### 6.5 与既有 `--prism-*` 变量的单向桥接规则
- `data-accent="blue|teal|green|graphite"` 通过覆盖 `--lg-accent` / `--lg-accent-hover` / `--lg-accent-ink` / `--lg-accent-soft` 实现主题色无损延续；
- 设置页的透明度与模糊滑块（`--prism-surface-opacity` / `--prism-blur`）**仅允许桥接至 L2 的 `--lg-surface-opacity` / `--lg-blur-scale`，彻底断开与 `--lg-content-surface`（L1 内容纸张）的任何关联**；
- `data-material="solid"` 强制触发 `--lg-reduced-transparency: 1` 降级分支；`data-motion="off"` 或 `data-reduce-motion="true"` 强制触发无动效降级分支。

---

## 7. WCAG 2.1 对比度实证基线

所有核心前景/背景组合均已按 WCAG 2.1 相对亮度公式（sRGB 线性化 + Alpha 合成至最坏典型穿透底层）实算校验，作为自动化单测与真机视觉盲审的硬性下限：

| 场景与前景 Token | 穿透合成背景（含最坏情况） | 实算对比度 | WCAG 等级 | 门禁底线 |
|---|---|---|---|---|
| Light `regular` 主文字 `#0f172a` | `rgba(246,249,254,0.78)` 覆于 `#eef2f9` 画布 | **16.64 : 1** | AAA | $\ge 7.0:1$ |
| Light `regular` 主文字 `#0f172a` | `rgba(246,249,254,0.78)` 覆于深色暗井 `#141a26` | **10.63 : 1** | AAA | $\ge 7.0:1$ |
| Light `regular` 次级文字 `#475569` | `rgba(246,249,254,0.78)` 覆于 `#eef2f9` 画布 | **7.06 : 1** | AAA | $\ge 4.5:1$ |
| Light `regular` 三级文字 `#55637a` | `rgba(246,249,254,0.78)` 覆于 `#eef2f9` 画布 | **5.67 : 1** | AA | $\ge 4.5:1$ |
| Light `regular` 主强调 `#2b4acb` / 香槟 `#8a5a12` / 翡翠 `#087f5b` / 绯红 `#b42330` | `rgba(246,249,254,0.78)` 覆于 `#eef2f9` | **6.65 / 5.51 / 4.66 / 6.07 : 1** | AA+ | $\ge 4.5:1$ |
| Dark `regular` 主文字 `#f1f5f9` | `rgba(20,27,40,0.76)` 覆于 `#090c12` 暗室 | **16.37 : 1** | AAA | $\ge 7.0:1$ |
| Dark `regular` 主文字 `#f1f5f9` | `rgba(20,27,40,0.76)` 覆于纯白 `#ffffff` 穿底答卷 | **7.18 : 1** | AAA | $\ge 7.0:1$ |
| Dark `regular` 次级 `#b6c2d4` / 三级 `#8b9bb4` | `rgba(20,27,40,0.76)` 覆于 `#090c12` | **9.96 / 6.36 : 1** | AAA / AA+ | $\ge 4.5:1$ |
| Dark `regular` 蓝宝石 `#748ffc` / 香槟 `#e5b869` / 翡翠 `#20c997` / 绯红 `#ff6b78` | `rgba(20,27,40,0.76)` 覆于 `#090c12` | **6.05 / 9.73 / 8.43 / 6.51 : 1** | AA+ / AAA | $\ge 4.5:1$ |
| `clear` 前景文字 `#f8fafc`（暗井浮层） | `rgba(24,32,48,0.42)` 覆于 `#141a26` 暗井 | **16.14 : 1** | AAA | $\ge 7.0:1$ |
| `clear` 前景文字 `#f8fafc`（亮图保护态） | `rgba(24,32,48,0.42)` + 35% 压暗层覆于 `#ffffff` | **4.75 : 1** | AA | $\ge 4.5:1$ |

- **硬性门槛**：正文与控件标签 $\ge 4.5:1$（核心标题与主操作按钮目标 $\ge 7.0:1$）；非文本 UI 边界（图标、焦点环、状态点、分割线）$\ge 3.0:1$；焦点外轮廓（`:focus-visible`）固定 `2px solid var(--lg-accent)` + `2px` offset。

---

## 8. Scroll Edge Effects 滚动穿底融合与 Electron 视口边界

### 8.1 真实穿底滚动架构（消灭“纯色死背景糊玻璃”）
1. **常规滚动页面**（历史账本、记录详情、评分标准、学情洞察、模型路由、设置、日志）：
   - 滚动容器（`.desktop-main`）铺满完整窗口高度（`100vh`），不再与顶栏/底栏硬切隔离；
   - 顶部 `GlassNavBar` 与底部 `GlassToolbar` 以悬浮定位叠于滚动容器上方，内容区设 `padding-top: var(--lg-chrome-top-offset)` 与 `padding-bottom: var(--lg-chrome-bottom-offset)`，初始静止时内容不被遮挡，向上/向下滚动时内容**真实穿行流过悬浮玻璃下方**，触发折射与 Vibrancy 透色反应；
   - 滚动边界叠加 `ScrollEdgeVeil`（`pointer-events: none`，垂直默认高度 `--lg-edge-veil-height`，支持 `top` / `bottom` / `both` 以及水平滚条专用的 `left` / `right` / `horizontal`，支持 `mask` / `scrim` / `hybrid` 模式，自动适配明/暗 L0 画布色），并由 `useScrollEdgeState` 监测 `scrollTop > 2px` / `remainingBottom > 2px`（或水平滚动偏移）动态切换 `data-scrolled="true"`，静止置顶时保持极简通透、内容滚入时平滑浮现渐隐纱幕与悬浮微投影。
   - **水平滚条强制羽化**：所有横向可滚动胶囊条与横滑卡片轨（如历史考次条 `.analytics-cohort-strip`、原卷切片胶囊条 `.optical-evidence-capsules`）必须启用水平 `ScrollEdgeVeil`（或等价 CSS `mask-image` 渐隐），彻底消灭窄屏（`1180×720`）下汉字被硬生生从中间劈断的刀切感。
2. **Electron 原生 `WebContentsView` 硬边界保护**：
   - 在内嵌阅卷网页激活态（如 `.desktop-shell.browser-active` 且处于 `stageView === "browser"`），由于操作系统级 `WebContentsView` 永远绘制在一切 HTML DOM 之上，**严禁让悬浮玻璃覆盖到原生 `WebContentsView` 矩形区域上**；
   - 该状态下保留顶/底非重叠安全带，并确保任意 L2 弹窗、命令面板或 Popover 展开时同步隐藏原生 `WebContentsView`，关闭后立即恢复像素级边界同步。

---

## 9. 原语组件家族与编程级防“玻璃叠玻璃”守卫契约

为保证 `src/design-system/*` 与上层业务壳层零摩擦协作，确立以下标准化原语接口契约：

### 9.1 原语组件矩阵
| 组件 / 模块 | 职责与光学分层 | 关键 Props / 行为约束 |
|---|---|---|
| `GlassProvider` | 全局主题、无障碍监听、性能预算与玻璃深度上下文根 | `theme?: "light" \| "dark" \| "system"`, `maxOpticalSurfaces?: number`（默认 `4`）, `onNestingViolation?: (info) => void` |
| `GlassFilterRegistry` | 单例 SVG `<defs>` 透镜折射滤镜宿主与 LRU 缓存池 | 零 DOM 布局占位；同一 `(shape, bevel, radiusBucket)` 共享唯一 `<filter id>`，超预算回落 Tier B |
| `GlassPortalBoundary` | **Portal 深度重置边界** | 为 `createPortal` 渲染的独立浮层（如由顶栏触发的诊断 Popover、全局模态框）显式将 `glassDepth` 归零，避免被 React Context 继承误判为 Glass-on-Glass |
| `GlassSurface` | 通用液态玻璃原语基座 | `variant: "regular" \| "clear" \| "tinted" \| "identity"`, `elevation: "float" \| "overlay" \| "chrome"`, `shape: "capsule" \| "pill" \| "panel" \| "sheet"`, `refraction: "auto" \| "optical" \| "vibrancy" \| "none"`, `sheen?: boolean`, `dimmingScrim?: boolean` |
| `GlassControl` | 玻璃内部交互控件 / 选中态内衬 | **多态支持 `as="button" \| "a" \| "div"`**（完整保留原生 `<a href>` 路由与无障碍语义）；**强制零 `backdrop-filter`**，仅以 Vibrancy 高对比内衬 + 1px 光学描边表达激活态 |
| `GlassNavBar` | 顶部悬浮导航胶囊壳层 | 内置 `GlassSurface(elevation="chrome", shape="capsule"\|"panel")` + 开启子上下文 `glassDepth + 1`；推荐仅在紧凑胶囊段启用 Tier A 光学折射 |
| `GlassToolbar` | 悬浮工具条 / 底部遥测胶囊 / 粘性操作条 | 支持 `edge="top" \| "bottom" \| "floating"`，供工作台控条、批量操作浮条、粘性保存条与底部遥测栏复用 |
| `GlassSheet` | 大面积悬浮面板（模态框、命令面板、可折叠侧轨） | 强制走 Tier B GPU 快路径（`refraction="vibrancy"`），内置可选 Scrim 与 `Escape` 关闭契约 |
| `GlassPopover` | 紧凑锚定弹出菜单 / 气泡 | 内置 `GlassPortalBoundary` + Tier B 快路径 + 视口 `16px` 钳位与方向翻转（对齐白皮书 §5.7） |
| `ScrollEdgeVeil` | 滚动穿底边界渐隐组件（垂直 + 水平） | `edge: "top" \| "bottom" \| "both" \| "left" \| "right" \| "horizontal"`, `mode: "mask" \| "scrim" \| "hybrid"`, `active?: boolean`, `size?: number`（兼容 `height?: number`）；全程 `pointer-events: none` |

### 9.2 编程级防“玻璃叠玻璃”守卫（`GlassContext` Guard）
1. 根级 L0/L1 内容区 `glassDepth === 0`；
2. 任何激活液态玻璃材质的 `GlassSurface`（及其衍生壳层 `GlassNavBar`、`GlassToolbar`、`GlassSheet`、`GlassPopover`）均向子树提供 `glassDepth + 1`；
3. 若子树中意外再次渲染 `GlassSurface`（即检测到 `parentDepth > 0` 且未经过 `GlassPortalBoundary`）：
   - **自动降级**：内层自动移除 `backdrop-filter` 与光学折射滤镜，挂载 `data-glass-degraded="nested-inner"`，转为清晰高对比 Vibrancy 内衬样式；
   - **开发/测试告警**：调用 `onNestingViolation` 回调并在非生产环境输出带组件定位信息的 `console.warn`，供 Vitest 单测显式断言阻断回归。

---

## 10. 无障碍与系统偏好优雅降级矩阵

| 系统 / 用户偏好触发条件 | 材质与透明度行为 | 折射 / 高光行为 | 动效与指针微光行为 |
|---|---|---|---|
| **默认完整模式**（Electron 43 Chromium GPU 可用） | L2 启用 `regular` / `clear` / `tinted` 液态玻璃；L1 恒为不透明高对比实面 | 紧凑胶囊（$\le 4$）启用 Tier A Snell+Squircle 折射；大面板启用 Tier B Vibrancy + 双层镜面高光 | 启用 `Spring` 阻尼（`120–220ms`）+ `rAF` 节流克制指针微光 |
| **`prefers-reduced-transparency: reduce`** 或 **`data-material="solid"`** | L2 全面退化为不透明高对比实面（Light `#f4f7fd` / Dark `#161d2b`，`backdrop-filter: none`），`data-glass-degraded="reduced-transparency"` | 关闭 SVG 位移折射，保留清晰的 `1px` 光学边线与分层阴影维持层次感 | 保持常规克制动效 |
| **`prefers-contrast: more`** 或 **`forced-colors: active`** | L2 退化为高对比实面，边框加清至 `1.5px solid var(--lg-content-border-strong)`，文本提升至 AAA 主色 | 关闭位移折射与低对比微渐变高光，确保边线与焦点环绝对锐利 | 保持克制或简化动效 |
| **`prefers-reduced-motion: reduce`** 或 **`data-motion="off"`** 或 **`data-reduce-motion="true"`** | 保持正常光学静态材质与层次 | 关闭指针跟随微光（`usePointerSheen` 停用，避免背景光斑移动引发眩晕） | `transition-duration: 0.01ms`、`animation: none`，取消弹簧过冲与平移动画，仅保留瞬时状态切换 |
| **非 Chromium 浏览器 / SVG `backdrop-filter` 不支持环境** | 保持标准 CSS `backdrop-filter: blur() saturate()` | `capabilities.ts` 检测后自动将 Tier A 无缝回落至 Tier B（零闪烁、无控制台报错） | 保持正常 |

---

## 11. 衡准（EquiGrade）美学融合与 Cloudstay 跨项目复用契约

### 11.1 衡准（EquiGrade）融合原则
- **保留精密光学教研仪器的克制感**：继承主仓 `design-directions.md` 确立的 **Platinum Pearl（`#eef2f9`）日间铂金钛** 与 **Obsidian Champagne（`#090c12` / `#e5b869`）夜间暗室** 双基因，保留皇家蓝宝石（`#3b5bdb`）主交互、拉丝香槟金（`#b7791f` / `#e5b869`）复核信号与深钛光学暗井（`#141a26`）；
- **释放最大有效阅卷视口**：顶栏与底栏维持紧凑悬浮形态（大窗有效视口 $\ge 91\%$，`1180×720` 小窗 $\ge 89\%$），绝不因引入液态玻璃而膨胀内边距或牺牲单屏可见记录数；
- **保护四大一线教师核心工件**：原卷图像与红框证据、KaTeX 公式（`.katex-safe-container` 零挤压）、逐小问得分树、学情分析表与打印报告恒定处于 L1 清晰层，不受任何玻璃折射或透明度滑块干扰。

### 11.2 Cloudstay 跨项目复用契约
`src/design-system/*` 严格遵循 **“光学引擎与品牌色盘解耦”** 原则：
1. **零业务耦合**：`src/design-system/` 内严禁出现 `equigrade`、`grading`、`rubric`、`zhixue` 等任何衡准业务词或业务数据依赖；
2. **Preset 覆写接入方式**：Cloudstay 引入同一套 `src/design-system/` 时，仅需在根层提供一个轻量的品牌 Preset CSS 文件，覆写以下 6 组语义变量即可完成品牌换肤，**无需修改任何光学物理参数、折射算法、玻璃组件或无障碍降级矩阵**：
   - `--lg-canvas-bg` / `--lg-canvas-ambient-1` / `--lg-canvas-ambient-2`（画布基底）
   - `--lg-accent` / `--lg-accent-hover` / `--lg-accent-ink` / `--lg-accent-soft`（品牌主色）
   - `--lg-success` / `--lg-warning` / `--lg-danger`（语义状态色）
   - `--lg-glass-regular-bg` / `--lg-glass-tinted-bg`（微染基色微调，须通过第 7 节 WCAG 对比度单测断言）
   - `--lg-font-sans` / `--lg-font-display` / `--lg-font-mono`（字体栈）
   - `--lg-chrome-top-offset` / `--lg-chrome-bottom-offset`（宿主顶/底栏几何尺寸）
