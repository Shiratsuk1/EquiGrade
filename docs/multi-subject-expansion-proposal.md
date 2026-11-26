# 《衡准 · 全学科智能手写阅卷工作台》全学科推广立项与架构对齐项目书

> **文档编号**：`HZ-ARCH-2026-MULTI-01`
> **文档定位**：面向架构评审、研发排期与学科教研对齐的顶层立项与技术规格书
> **编制基线**：基于当前仓库生产代码实证（`confirmed`）、[55 条真实多模态思维链实证定律](llm-autograding-cot-empirical-lessons.md) 与 [科研及商业化路线图](research-and-commercialization-roadmap.md)
> **目标覆盖范围**：K12 九大学科（数学、物理、化学、生物、语文、英语、历史、思想政治、地理）及高校理工科/通识课程拓展（覆盖 28 类主力题型）
> **确定性分级说明**：文中所有陈述严格区分 **`confirmed`**（已在当前仓库代码或实测日志中直接核实）、**`likely`**（基于教育测量规律与现行架构推导的工程方案与预期测算）、**`unknown`**（尚未跨学科实卷采样的待测指标）。

---

## 第一章：项目立项背景、第一性原理抽象与核心不变量延续

### 1.1 立项背景与战略目标

「衡准」当前已验证一套在高风险理科手写阅卷场景下极难被替代的技术闭环：基于 **Stage 1 零先验空间墨迹分层（`NextGen`）** 抑制参考答案先验脑补（PDE），基于 **本地 `sharp` 密度波谷纠偏与 `Lanczos3` 超分微距对比** 克服涂改与印刷底图干涉，并由 **`server/gradingEngine.ts` 确定性计分权威** 彻底消灭大模型算术幻觉与无证据扣分（`confirmed`）。

然而，学校与教培机构的真实批改需求天然是全学科的。单科物理工作台在跨科推广时面临一个根本抉择：如果为语数外理化生政史地各复制一套提示词和流水线，系统维护成本将呈 9 倍膨胀；如果把所有学科的阅卷口径揉进同一份巨型 Prompt，则会立刻触发 [55 条思维链实证发现](llm-autograding-cot-empirical-lessons.md#L148) 的**「微矛盾十倍放大定律」**，导致推理 Token 暴增与判分标准互相打架。

本项目的战略目标，是将「衡准」从单一的**高中物理评分台**升级为**全学科统一架构的手写阅卷工作台**：在保持单科物理已有工程精度与零退化红线的前提下，通过最小侵入式的架构抽象，覆盖 K12 全学科及高校理科常见题型，并维持可审计、可回放、可控成本的无人值守与人机协同闭环。

### 1.2 第一性原理核心论断：三维正交解耦架构

从教育测量学与多模态视觉感知的第一性原理出发，**决定 AI 阅卷流水线如何编排的不是“9 门学科名称”，而是“作答形态与计分数学模型”**。英语单词拼写与语文古诗文默写共享相同的「零先验字符盲读 + 零容错字形校验」拓扑；历史材料解析与生物长句机理共享相同的「要点采意 + 封顶累加 + 原文证据锚定」拓扑；数学立体几何证明与物理非终值短路推导共享相同的「步骤逻辑依赖校验」拓扑。

因此，全学科推广必须严格采用三维正交解耦架构：

$$\text{全学科阅卷系统} = \text{通用视觉取证内核（L0）} \times \text{五大评分范式（L1）} \times \text{可插拔学科包（L2）}$$

- **L0 通用视觉取证内核**：负责预处理去阴影与对比度增强、零先验感知隔离、五层空间墨迹分离（`active` / `struck_out` / `overwritten` / `marginal_draft` / `printed_artifact`）、局部超分切片、同卷笔迹校准拼版、反洗白仲裁、分片不可变账本与网页防串卷提交。**跨学科复用度约 85%–95%（`likely`）**。
- **L1 五大评分范式（`GradingParadigm`）**：决定 Stage 1 感知粒度（字符级 / 逐行级 / 段落级 / 锚点直评）、快速通道准入条件、计分聚合数学模型（`sum_points` / `any_k_cap` / `best_of_paths` / `band_matrix`）以及风险复核触发规则。
- **L2 可插拔学科包（`SubjectPack`）**：封装每个学科独有的 300–500 字阅卷公理、本地确定性验证插件（物理矢量与符号探针、数学区间集合与 SymPy、化学原子与电荷守恒、语英字形与拼写校验）、前端渲染扩展（如化学 `mhchem`）及 L1/L2 学情能力维词典。

### 1.3 必须零退化延续的 5 项红线不变量

全学科扩张期间，必须无条件继承现有工程宪章（`AGENTS.md`）规定的五条不可违背红线：

1. **防串卷与站点提交状态安全（最高优先级）**：无论扩展至何种学科、单页或双页拼接图，写分与提交前必须完整通过 `pageKey` + `pageToken` + `imageHash` 三重 `assertSameAnswer` 同步校验；网阅回读状态不明时必须立即暂停等待人工核对（`confirmed`）。
2. **后端确定性计分权威**：模型永远不输出最终总分；总分、小问封顶、多路径取高分、分档区间校验及扣分上限均由 `server/gradingEngine.ts` 按锁定版本 `Rubric` 确定性重算（`confirmed`）。
3. **零先验防洗白与确认偏误隔离**：在存在字形/字符硬性精度要求的题型（选填、默写、拼写、化学式、实验读数）中，Stage 1 严禁接触参考答案与题干具体数值；即使主观材料题也必须在独立感知作答文本后再对照采分要点，阻断「标答引力场」（`confirmed` / `likely`）。
4. **原图坐标级可回放证据链与历史不可变**：每条给分/扣分/失分判据必须关联可回溯至原卷像素坐标的证据行或关注框；重评或标尺校准后只能以 `previousResultId` 追加版本链，严禁覆盖既有批改记录（`confirmed`）。
5. **第一性原理公理化与零案例补丁铁律**：严禁向提示词或代码中写入具体考题的诗词句、化学方程式特例、数学题数值或单校作文题偏置；所有纠偏必须沉淀为学科通则或确定性算法模块（`confirmed`）。

---

## 第二章：现有系统基线与全学科推广的 7 大结构性缺口审计（`confirmed`）

在修改任何代码前，本文档对当前仓库进行了逐文件静态审计。下表列出了阻碍系统走向全学科的 7 大已证实结构性缺口与精确代码锚点：

| 缺口编号 | 结构性缺陷 | 精确代码锚点（已核实） | 跨学科阻塞影响 |
|---|---|---|---|
| **G1** | **计分引擎强锁定「终值对即满分」，缺聚合数学模型** | `shared/types.ts` L220；`server/gradingEngine.ts` L297；`server/schemas.ts` L770；`server/workflows.ts` L822、L853、L1000、L1382、L2164 | 数学证明题结论印在题干中，抄写结论即判 `correct` 触发 `grantsFullCredit` 直接给满分；无法表达文综「任答 $K$ 点封顶」、一题多解取高分及作文「五档制矩阵 + 全局扣分」。 |
| **G2** | **题型二分法与结构槽位专供物理** | `shared/types.ts` L34（`["large", "small"]`）、L202（`ScorePoint.type`）；`server/nextgenGrading/schemas.ts` L208–218、L324–328；`server/nextgenGrading/index.ts` L62–82；`server/nextgenGrading/visualComposer.ts` L65–75 | 无法区分需要盲读转写的简答题与需要整篇评估的大作文；`structureSlots` 强设根号/科学计数法/单位字段；作图题仅通过 `/图像\|作图\|连线\|描点\|光路\|力图\|电路图/` 正则探测。 |
| **G3** | **确定性验证器强绑定物理并拒收数学核心语法** | `server/physicsAnswerEquivalence.ts` L17–18、L150–206；`server/nextgenGrading/symbolicEvaluator.ts` L186、L199；`server/nextgenGrading/symbolicPrecheck.ts` L83；`server/nextgenGrading/inkReconciler.ts` L170 | `symbolicEvaluator.ts` L186 显式拒收 `[,，;；、≠≈<>≤≥±∓]`，直接拦截数学区间、集合、不等式、坐标与多解；选择域硬编码 `[A-F]{1,6}` 无法兼容英语七选五 `A-G` 或判断题 `T/F`；无化学原子/电荷守恒与语英字形校验器。 |
| **G4** | **提示词硬编码物理语境且建标 Schema 缺跨科字段** | `shared/modelPrompts.ts`（68 行含“物理”，71 行匹配物理专项词）、L340–344（`getBuiltInSystemPrompt`）；`server/schemas.ts` L115（`rubricGenerationSchema`） | 提示词路由仅接受 `(routeKey, questionType, options)`，无 `subject` 与 `gradingParadigm` 维度；建标 Schema 无法生成封顶要点组、互斥解法路径、作文档位表与字数扣分规则。 |
| **G5** | **视觉预处理缺格子纸处理，公式渲染缺化学且误判文科** | `server/nextgenGrading/visualComposer.ts`；`package.json` L29（仅 `katex`）；`shared/formulaProtocol.ts` L91；`src/math.ts` L7（`isLikelyFormula`） | 语文 800 字方格纸/英语四线三格在 `sharp` 前景掩码中易被视为噪声或截断；缺 `mhchem` 无法渲染化学 `\ce{...}`；JSON 转义兜底未收录 `\ce`、`\rightleftharpoons`、`\cup`、`\cap`；纯英文连字符/编号易被 `isLikelyFormula` 误送 KaTeX 吞掉空格。 |
| **G6** | **批后学情分析（L1+L2）深度绑定物理量与物理素养** | `shared/learningAnalyticsTypes.ts` L3–59；`server/learningAnalytics.ts` L120–219 | 硬编码 9 个 `PHYSICS_COMPETENCY_KEYS` 与 12 个 `WRONG_ANSWER_CATEGORIES`；内置 `eV ↔ J`（`1.602e-19`）与物理极性词典；L1 错答聚类面向短表达字符串，无法统计文综失分要点组合与作文档位分布。 |
| **G7** | **网阅站点多图/多框与批量进图上限受限** | `electron/plugins/zhixueAdapter.ts` L100–116；`electron/plugins/zhixueLogic.ts` L36；`server/index.ts` L78、L736、L754 | 智学网适配器仅抽取单张最大图，无法合并语文/英语作文双页答卷；`buildZhixueScorePlan` 强制 `fields.length !== 1` 报错，不支持分小题/分维度多框回写；本地上传接口硬限制单次最多 30 张图。 |

### 缺口深度解剖（重点工程实证）

- **关于 G1 的危险性实证**：虽然 `shared/types.ts` L220 已预留 `finalAnswerPolicy: "full_credit" | "process_required"`，但在 `server/gradingEngine.ts` L297 实际执行的是 `const grantsFullCredit = finalAnswerStatus === "correct";`，同时 `server/schemas.ts` L770 将 `rubricJsonSchema` 中的 `finalAnswerPolicy` 枚举缩窄为 `["full_credit"]`，`server/workflows.ts` 在建标与校准路径（L822、L853、L1000、L1382）全部强制覆写为 `"full_credit"`。一旦直接用当前代码批改数学立体几何证明题或物理推证题，只要模型看到考生抄了一遍题干待证结论，后端就会无条件把整题改判为满分。
- **关于 G3 的语法拦截实证**：`server/nextgenGrading/symbolicEvaluator.ts` L186 的拦截正则 `[,，;；、≠≈<>≤≥±∓]|\\(?:neq|approx|pm|mp|le|ge|leq|geq)\b` 在物理单值表达式里是防多空串值的安全护栏，但在高中数学中，定义域与值域（`(-1, 3]`）、集合（`\{x | x \ge 2\}`）、向量坐标（`(2, -3)`）和解集（`x=1 或 x=2`）恰恰都包含逗号、括号与不等号，导致数学填空题几乎 100% 在本地符号预检中返回 `null`（失能）。
- **关于 G5 的视觉与渲染实证**：`shared/formulaProtocol.ts` L91 的 `unsafeLatexJsonEscapePattern` 当前只保护了 `bar|beta|begin|...|triangle` 等命令；化学与数学高阶排版高频出现的 `\ce`（无控制符风险但需扩展渲染）、`\rightleftharpoons`（前缀 `\r` 会被 JSON 损坏为回车符！）、`\to`（前缀 `\t` 会被损坏为制表符！）、`\cup`/`\cap` 与 `\neq`、`\forall` 需要纳入统一保护；而 `src/math.ts` L7 的正则 `[+*/<>]|...|[a-zA-Z]\s*\d` 若直接用于英语试卷（例如 `Part 2` 或 `well-known`），会将普通英文短语误判为数学公式送入 KaTeX。

---

## 第三章：全学科各题型批改要求深度论证与设计对齐

本章逐科论证 K12 九大主科及高校拓展共 **10 大板块、28 类核心题型** 的真实考场尺度、手写视觉痛点以及与「衡准」架构的精确对齐规格。

### 3.1 数学（高中 / 初中）

#### （1）选择与客观填空题
- **考场阅卷尺度与测量要求**：
  - 单选/多选容许集合等价但不允许出现区间/顺序误判；填空题核心考查**集合与区间表达**（开闭端点 `[a, b)` 与不等式 `a \le x < b` 的等价与严格区分）、**多解与带参解集**（如 `{1, -2}`、`x=0 或 x=2`、`k\pi + \frac{\pi}{6}, k \in \mathbb{Z}`）、**根式/分式/对数化简形式**（通常接受未有理化或等价对数底变换，除非题干注明最简形式）以及**向量坐标与圆锥曲线标准方程**。
- **手写视觉痛点与 VLM 常见翻车**：
  - 圆括号 `(` 与方括号 `[` 在手写连笔下高度相似（开闭区间一步之差直接全扣）；无穷符号 `\infty` 与数字 `8` 混淆；集合作答漏写大括号 `{}` 或漏写 `k \in \mathbb{Z}` 整数声明；选择题涂改划斜线被误拼为字母 `D` 或 `L`。
- **与衡准设计对齐**：
  - 归属范式：**`atomic_blank`**（`finalAnswerPolicy: "full_credit"`）。
  - Stage 1 启用字符级零先验盲读，结构槽新增 `domainKind: "interval" | "set" | "tuple" | "equation"`，强制识别开闭括号、端点符号与周期补充条件。
  - 本地验证器：扩展 `symbolicEvaluator.ts` 为「数学表达式与集合/区间归一化引擎」，将 `(a, b]` 解析为 `{leftOpen: true, rightOpen: false, lowExpr, highExpr}` 并在端点独立执行多点探针；向量/多解支持有序元组与无序集合两档模式。
  - 区间端点括号模糊（`(` vs `[`）直接触发 Stage 3 4x 无损微距仲裁。

#### （2）常规计算与多方法解答题（数列、概率统计、导数、解析几何）
- **考场阅卷尺度与测量要求**：
  - 一题多解极其普遍（例如解析几何联立 $x=my+t$ 与 $y=kx+b$、数列用错位相减法与裂项相消/待定系数法、立体几何建系坐标法与纯几何法）。
  - 对导数与含参分类讨论题，要求**分类不重不漏且边界可合并**，各分类分支独立赋分；概率统计重视随机变量分布列规范（所有概率之和为 1、列表/公式列式清晰），允许小数与最简分数等价。
- **手写视觉痛点与 VLM 常见翻车**：
  - 解析几何联立消元过程极长，考生频繁跨栏书写、局部划除整块重算；分类讨论写漏某一边界（如 $a=0$ 或 $\Delta=0$）时，大模型看到最终综合结论正确就顺带“脑补”给全部分类分；`a_n` 与 `a_n+1` 上下标偏移导致错判。
- **与衡准设计对齐**：
  - 归属范式：**`stepwise_derivation`**（常规计算可配 `full_credit` 或按需设 `process_required`；多分支综合大题启用 `scoringAggregation: "best_of_paths"`）。
  - 建标阶段将平行解法（如 `路径A：几何法` vs `路径B：空间向量法`）编译为互斥评分路径组，本地 `gradingEngine.ts` 分别累计各路径得分后确定性取最大值，杜绝模型把两条路线的分混加超满分。
  - Stage 1 使用 `inkRowBands` 自动行带回填；若采用分类讨论题型，在 `SubjectPack("math")` 公理中声明「各讨论区间必须有独立卷面算式锚点，禁止用汇总结论倒推分类成立」。

#### （3）立体几何与代数证明题（全学科改造关键靶点）
- **考场阅卷尺度与测量要求**：
  - **待证结论已明文印在题干中**（如“证明：$AE \parallel$ 平面 $BDF$”或“求证：$f(x) > 0$”）。
  - 严格依据**证明链前置条件**采分：例如线面平行必须同时出现「线在面外（或注明）+ 线在面内 + 两线平行」三要素；建系法必须验证两两垂直建立空间直角坐标系、写出关键点坐标与法向量计算方程；数学归纳法必须同时包含 $n=n_0$ 奠基验证与 $n=k \to k+1$ 归纳假设使用。跳步或漏核心条件即使写出最终结论也不得给分。
- **手写视觉痛点与 VLM 常见翻车**：
  - 现有 `grantsFullCredit = finalAnswerStatus === "correct"` 会直接毁掉所有证明题；此外考生经常把辅助线画在印刷立体图上而文字仅写“连接 $EF$”，只看文字区域会误判 `not_present`。
- **与衡准设计对齐**：
  - 归属范式：**`stepwise_derivation`**，且建标 Schema 强制锁死 **`finalAnswerPolicy = "process_required"`**（完全关闭终值满分短路）。
  - `ScorePoint.type` 使用新增的 `"proof_step"`，每个得分点可定义 `requiredPremises`（前置逻辑条件）。
  - 视觉输入强制同步绑定原题图（或含学生手绘辅助线的题图裁剪区），避免辅助线作图与文字证明割裂。

#### （4）函数图像、几何辅助线与统计图表作图题
- **考场阅卷尺度与测量要求**：
  - 考查函数图像渐近线、关键零点/极值点位置、单调区间凹凸性与端点的空实心圆点（`○` vs `●`）；统计直方图组距高度。
- **手写视觉痛点与 VLM 常见翻车**：
  - 局部切片裁剪容易切掉坐标轴刻度；空心点与实心点在低分辨率下极易反转。
- **与衡准设计对齐**：
  - 归属范式：**`visual_diagram`**（`structureSlots.kind = "diagram"`）。
  - 禁用选择题穿透斜线过滤器；自动保留坐标轴全框；Stage 1/2 提取结构化图形特征观测清单（零点区间、凹凸性、端点空实心、渐近线趋势）交逐项 `diagram_feature` 采分点校验。

---

### 3.2 物理（高中 — 现有基线回融与补全）

- **既有成熟能力（`confirmed`）**：
  - 选择/填空/实验读数/作图（`small` $\to$ `atomic_blank` / `visual_diagram`）与多过程计算大题（`large` $\to$ `stepwise_derivation`）已有完备的 `signPolicy`（6 档方向与做功主体）、`precisionPolicy`（4 档尾零与有效数字）、多变量无理点探针、$\pm 0.5$ 分度格描点容差及等价物理建模公理。
- **全学科推广中的物理自身补全项**：
  1. **物理关系式推证题**（如推导开普勒第三定律表达式、证明某物理量守恒）：此前因全线强制 `full_credit` 存在抄题干结论漏洞，现可同步切入 `finalAnswerPolicy = "process_required"`，与数学证明题共用同一套无短路后端引擎。
  2. **物理专业模块解耦**：将 `server/physicsAnswerEquivalence.ts`、`shared/modelPrompts.ts` 中的物理公理及 `shared/learningAnalyticsTypes.ts` 中的 9 维物理能力指标正式注册为首个标准 **`SubjectPack("physics")`**，作为其余学科包的黄金参照实现（Reference Implementation），确保原有基线 100% 零回归。

---

### 3.3 化学（高中 / 初中）

#### （1）化学用语与方程式（化学式、电子式、离子/热化学/电极方程式）
- **考场阅卷尺度与测量要求**：
  - 高考化学对化学用语执行近乎零容错的硬尺度：**元素符号大小写**（`Co` vs `CO`）、**角标数字**、**配平系数与最简整数比**、**可逆号 $\rightleftharpoons$ 与等号 $=$ 区分**（弱电解质电离、水解、可逆平衡错写等号扣全分或扣半分）、**反应条件**（高温、加热 $\Delta$、催化剂、放电）、**气体/沉淀符号 $\uparrow/\downarrow$**、**热化学方程式必须含物质聚集状态 `(s)/(l)/(g)/(aq)`、$\Delta H$ 正负号与单位 $\mathrm{kJ\cdot mol^{-1}}$ 及其与系数成比例**。
- **手写视觉痛点与 VLM 常见翻车**：
  - 手写 `CO` 与 `Co`、`Cl` 与 `C_1`、`Fe^{2+}` 与 `Fe^{3+}`、`=` 与 `\rightleftharpoons` 极易被语言模型按题目常识“顺手补平”——例如学生忘了配平系数 `2` 或漏写 `\Delta H` 负号，普通 VLM 常在看到主体物质正确后脑补通过。
- **与衡准设计对齐**：
  - 归属范式：**`atomic_blank`**。
  - **Stage 1 零先验字符盲读**严格转录卷面原始化学式、系数、符号与上下标，严禁自动配平。
  - **确定性下沉（化学本地核心引擎）**：在 `SubjectPack("chemistry")` 中编写纯 TypeScript **化学方程式解析与守恒校验器**（不依赖外部 CAS）：
    1. 解析左/右端各物种与计量系数，确定性校验**原子守恒（各元素原子数两边是否严格相等）**与**离子电荷守恒（两边净电荷数是否相等）**——一旦两边不守恒，无需任何模型推测即可直接确定性拦截为 `incorrect` 或触发精细扣除；
    2. 比对连接符集合（`=` / `->` / `<=>`）、状态标签及热化学 `\Delta H` 量值比例。
  - 前端与 PDF 讲评接入 `katex/contrib/mhchem`，支持 `\ce{...}` 标准化学排版。

#### （2）专有名词、实验操作现象与仪器名称填空
- **考场阅卷尺度与测量要求**：
  - 高频错别字**一字错即 0 分**（硬性规则）：`酯化/脂化`、`铵盐/氨盐`、`苯/笨`、`酚酞/份酞`、`溴水/臭水`、`醛基/全基`、`坩埚/甘锅`、`长颈漏斗/分液漏斗`、`容量瓶未注明规格（如 250 mL）`。
- **手写视觉痛点与 VLM 常见翻车**：
  - 手写偏旁部首涂连（`月` 旁 vs `酉` 旁、`钅` 旁 vs `金` 旁）导致通用 VLM 根据语义强行输出正确字，掩盖学生的错别字（典型「标答引力场洗白」）。
- **与衡准设计对齐**：
  - 归属范式：**`atomic_blank`** + `strict_literal`（字形零容错策略）。
  - 针对疑似偏旁涂连或被盲读与判分产生分歧的空位，Stage 3 拉起 `4x` 最近邻像素微距 + 同卷笔迹拼版，专门对比偏旁笔画结构；命中 `ConfusableCharacterDictionary("chemistry")` 常见错别字表时一票否决计 `0` 分。

#### （3）有机结构简式、键线式与实验装置图
- **考场阅卷尺度与测量要求**：
  - 有机结构简式/键线式：核心核查**碳骨架长度与支链位置、苯环与环己烷区分（内部圆圈/共轭双键）、碳碳双键/三键、官能团连接原子朝向（如 `-NO_2` vs `-O-NO`、`-CHO` vs `-COH`、酯基 `-COO-` 左右反转）与碳四价氢原子饱和度**。
- **手写视觉痛点与 VLM 常见翻车**：
  - 键线式拐点漏数 1 个碳、苯环漏画内部圆圈、手写 `-CH_2-` 涂改重描；同时物理原有的 `analyzeChoiceCropStrikeThrough` 若误用于图形空，会把键线式斜线段误报为“删除线”。
- **与衡准设计对齐**：
  - 归属范式：**`visual_diagram`**。
  - 显式禁用选择题穿透斜线启发式；Stage 1/2 要求模型在 `structureSlots.diagramObservation` 中按结构化清单逐项清点：**骨架碳数、不饱和键位置、杂原子官能团连接方向、每碳成键总数（四价自检）**，交由图形特征评分点逐项采分。

#### （4）工业流程、实验原因与原理阐释简答
- **考场阅卷尺度与测量要求**：
  - 高考工艺流程题关注“控制变量—操作手段—平衡/速率/沉淀转化机制—目标结果”四段因果链（例如“加稀硫酸调 pH 至 3.5 的目的：抑制 $Fe^{3+}$ 水解的同时使杂质离子完全沉淀且不引入新杂质”）。漏核心因果链或答非所问只给部分分。
- **手写视觉痛点与 VLM 常见翻车**：
  - 考生字数多、语序倒置或混写化学式与中文，传统字符串匹配彻底失效；模型容易被“看起来像模像样的模板套话”欺骗给满分。
- **与衡准设计对齐**：
  - 归属范式：**`rubric_keypoint`**。
  - 采用「操作措施 + 核心原理 + 目标效果」三元采分点拆解；支持 `any_k_cap`（如“写出任两条提高浸出率措施即可”）；Stage 1 执行去标答客观长段转录，Stage 2 要求逐字引用学生原文片段并核查是否落入题干特定物质体系。

#### （5）化学定量计算大题
- **考场阅卷尺度与测量要求**：
  - 涵盖滴定计算、热重曲线质量分数、平衡常数 $K_p/K_c$ 与转化率推导。重视公式/关系式列式、有效数字/百分比精度以及过程单位规范（如 $\mathrm{mol\cdot L^{-1}}$、$\mathrm{g\cdot mol^{-1}}$）。
- **与衡准设计对齐**：
  - 归属范式：**`stepwise_derivation`**（直接复用数值等价、有效数字、`best_of_paths` 守恒法/差量法/常规列式多解取高，结合化学单位集）。

---

### 3.4 生物（高中 / 初中）

#### （1）核心概念填空与遗传基因型书写
- **考场阅卷尺度与测量要求**：
  - 专业名词零容错（如 `斐林试剂 / 菲林试剂`、`拟核 / 拟和`、`神经递质 / 神经递汁`、`线粒体`、`类囊体薄膜`）；基因型大小写与上下标严格区分配子与杂交组合（如 `AaX^B X^b` 错写为 `AaX^b X^b` 或 `AA` 全错）。
- **与衡准设计对齐**：
  - 归属范式：**`atomic_blank`** + `strict_literal` + 大小写敏感模式（`caseSensitive = true`）。接入 `ConfusableCharacterDictionary("biology")` 生物高频错字库与基因型正则规范校验器。

#### （2）长句机理阐释与实验设计探究题
- **考场阅卷尺度与测量要求**：
  - 高考生物近年“长句表述题”区分度极高，评分核心在于**因果链条无断点**（如激素调节“某刺激 $\to$ 某感受器/细胞 $\to$ 某激素分泌变化 $\to$ 靶器官生理效应 $\to$ 指标结果”）以及实验设计五原则（分组编号、等量适度控制无关变量、单一自变量处理、相同适宜条件培养、观察因变量指标并建立**预期结果与结论的一一对应**）。只写“促进生长”而缺中间信号通路或漏对照组均按步扣分。
- **与衡准设计对齐**：
  - 归属范式：**`rubric_keypoint`**（强制 `process_required`）。
  - 采分点显式标注「因果连接节点」与「实验对照硬门槛」（缺对照组实验步骤直接封顶半数以下或扣固定分）；Stage 1 去评分要点客观转录全段手写，防模型因见“大体方向对”就放过逻辑断层。

#### （3）遗传系谱推导与遗传图解作图
- **考场阅卷尺度与测量要求**：
  - 遗传图解有铁板一块的格式采分点：`P`（亲代）/ `F1` / 配子符号、`×`（杂交）或 `⊗`（自交）箭头、表现型标注、基因型标注、子代比例。缺任一规范要素（如漏写配子或漏写表现型）固定扣 1–2 分。
- **与衡准设计对齐**：
  - 归属范式：**`visual_diagram`**（与 `stepwise_derivation` 结合）。
  - 将“亲代符号与基因型/表现型”“配子推导”“子代基因型/表现型及比例”拆解为独立 `diagram_feature` 采分点，逐项核查卷面图文要素完整度，本地引擎汇总得分。

---

### 3.5 语文（高中 / 初中）

#### （1）古诗文名句默写与字词书写（极具差异化口碑场景）
- **考场阅卷尺度与测量要求**：
  - **绝对零容错**：每空只要出现**错字、别字、漏字、添字、颠倒字序或涂抹无法辨认的笔画**，该空无条件计 **`0` 分**（不存在“错一个字扣 0.5 分”）。典型高频错字如：`锲而不舍`（契/锲）、`渺沧海之一粟`（栗/粟）、`赢得仓皇北顾`（仓皇/苍黄）、`授人以渔`（鱼/渔）、`唯见江心秋月白`（唯/惟，需按指定版本）。
- **手写视觉痛点与 VLM 常见翻车**：
  - 这是通用多模态大模型翻车最惨重的题型之一：VLM 具有极强的古诗词自回归语言先验，看到“锲”少一撇或写成“契”，极易在知道答案的情况下自动输出正确汉字并给满分。
- **与衡准设计对齐**：
  - 归属范式：**`atomic_blank`** + `strict_literal`（字级完全匹配 + 异体字白名单配置）。
  - **衡准核心壁垒正中靶心**：Stage 1 严禁提供诗词上下句或参考答案，强制盲读员像古文字校对员一样按笔画结构逐字客观抄录可疑字；随后由本地确定性字形比对器与标准字库逐字 `char-by-char` 精确比对（同时结合异体字受控白名单）；一旦 Stage 1 盲读出现与标答不同的疑似笔画或低置信度字，自动切出 `4x` 无损微距拼版送 Stage 3 高预算复审，彻底堵死 VLM 古诗文语言脑补漏洞。

#### （2）文言文句子翻译
- **考场阅卷尺度与测量要求**：
  - 高考标配赋分结构：**“关键采分点（重点实词、虚词、词类活用、特殊句式，每点 1 分）+ 句意整体通顺度（1 分）”**，通常每句 4–5 分。只猜对大意但漏译关键实词，必须按点扣分；关键词全对但语序颠倒生硬，扣去句意分。
- **与衡准设计对齐**：
  - 归属范式：**`rubric_keypoint`**（复合权重）。
  - 将每道翻译题拆解为若干 `keypoint` 采分点（注明文言词语原型与可接受现代汉语等效译法）+ 1 个独立的 `text` 类型「大意通顺度」采分点，同时设置规则：**若有效译词命中数为 0，句意通顺度封顶 0 分**（防止学生脱离原文瞎编通顺句子骗分）。

#### （3）现代文阅读、古诗词鉴赏与语用主观简答
- **考场阅卷尺度与测量要求**：
  - 注重“意对即可”，常见「手法/特征（1 分）+ 结合原文分析（1 分）+ 情感/效果作用（1 分）」结构，或「给出 5–6 条参考要点，任答对 3 点即得满分 6 分（`any_k_cap`）」。部分地域阅卷要求“分条分点作答，逻辑清晰”。
- **与衡准设计对齐**：
  - 归属范式：**`rubric_keypoint`** + `scoringAggregation: "any_k_cap"`（支持设置 `pointCap` / `maxScore` 封顶）或 `sum_points`。
  - Stage 1 对分条作答区执行去标答忠实段落转录，Stage 2 对每个采分点判定是否满足时必须给出 `evidenceQuote`（学生卷面原话逐字摘录）与对应区块坐标，禁止“空口给分”；支持教师通过「先试批改 5 份」快速锁定本校语文组“踩点宽严尺度”。

#### （4）微写作与大作文（60 分高权重深度区）
- **考场阅卷尺度与测量要求**：
  - 实行**四档/五档分档赋分制（Band Matrix）**（一类 51–60、二类 43–50、三类 35–42、四类 0–34），综合考查切题立意（最关键，跑题直接落入三类下/四类）、材料与思辨深度、结构与文采。
  - **硬性格式扣分项（`GlobalDeductionRule`）**：缺题目固定扣 2 分；字数不足 800 字（如每少 50 字扣 1 分，不足 400 字归四类封顶）；错别字每字扣 1 分（最多扣 3 分，不重复扣）；抄袭/严重套作直接大幅降档。
- **手写视觉痛点与 VLM 常见翻车**：
  - 800 字手写跨正反两页方格纸，如果沿用理科 Stage 1 逐行拆 `inkSegments` 盲读，单篇将消耗上万输出 Token 并极易被 `maxOutputTokens` 截断；方格纸印刷网格会严重干扰前景墨迹波谷算法；此外，单一模型直接给 0–60 离散整数存在 $\pm 4 \sim 8$ 分的标尺漂移风险。
- **与衡准设计对齐**：
  - 归属范式：**`holistic_banded`**（强制 `process_required` + **锚卷校准 + 人机协同终审 HITL**）。
  - **感知层特化**：跳过 Stage 1 逐字盲读，启用整图多页拼接 + 格子纸印刷格子去网格滤波（关闭波谷投影裁切）；模型在直评阶段先输出「立意提炼与切题判定、结构提纲、3–5 个关键高亮句与病句/错别字坐标锚点、估计字数区间（利用格子纸行数×每行格数辅助估算）」以及各维度分档；
  - **确定性计分与防漂移**：本地引擎核查分档区间与模型子分一致性，自动叠加字数/标题/错别字硬扣分；**批前强制通过本校教师选定的 3–6 份“一/二/三类锚卷”校准评分标尺**；对处于切题边缘、分歧大或低置信度作文自动标红分流人工复核（定位为“AI 锚定初评 + 批注生成 + 风险分流助手”，严守商业与教研合规边界）。

---

### 3.6 英语（高中 / 初中）

#### （1）语法填空、单词拼写与七选五阅读
- **考场阅卷尺度与测量要求**：
  - **七选五**：选项域为 `A–G`（7 选 5），必须匹配唯一大写字母；
  - **语法填空与单词拼写**：严格检查**拼写正确性、单复数（`-s/-es`）、动词时态语态（`-ed/-ing`）、词性转换、比较级、冠词以及句首字母大写**；受控等价仅限明确指定的**英美拼写变体**（如 `color/colour`、`program/programme`）。一个字母写错/漏写直接 `0` 分。
- **手写视觉痛点与 VLM 常见翻车**：
  - 英语草写连笔下 `u/n`、`a/o`、`r/v`、`e/c`、`cl/d` 粘连极多；VLM 自身英文语言模型先验极强，只要上下文是 `He is a good studnt`，大模型有极高概率自动脑补成 `student` 并判对！
- **与衡准设计对齐**：
  - 归属范式：**`atomic_blank`**（选项域动态扩展至 `[A-G]`）。
  - **Stage 1 零先验字符盲读（绝对隔离句子上下文或只看微距切图）**：这是衡准反制 VLM 英文拼写脑补的杀手锏。Stage 1 纯按笔画转录字母序列（标明可疑双字母粘连或连笔候选），本地**英美拼写与大小写规范校验器**确定性比对；如有粘连歧义或涂改划除，触发 `4x` 像素微距 + 同卷字母样本拼版（对比考生自己在其他空写的 `a/o/u/n/e` 笔迹）进 Stage 3 终审。

#### （2）短文改错与微句翻译
- **考场阅卷尺度与测量要求**：
  - 短文改错看重修改位置符号（划除 `\`、添词 `^`、替换）与修改结果双重一致（仅改对词但画错位置符号不给分）；微句翻译按固定搭配/从句结构/时态语态分点采分。
- **与衡准设计对齐**：
  - 归属范式：`atomic_blank`（短文改错拆位比对）与 `rubric_keypoint`（句译采点）。在视觉层保留删除线与插入符 `^` 的空间相对位置记录（改错题严禁简单把 `struck_out` 当空忽略，必须记录“被划掉的旧词 $\to$ 替换后的新词”二元组）。

#### （3）应用文写作（15 分）与读后续写（25 分）
- **考场阅卷尺度与测量要求**：
  - **全国新高考五档制评分标准**：
    - 应用文（15 分，第五档 13–15 分）：要点全覆盖（目的、建议/安排、交际得体）、丰富高级词汇与复杂句式、语法错率、词数 $\ge 60$ 词（不足 60 词酌情扣 2 分）。
    - 读后续写（25 分，第五档 21–25 分）：重点考察**与原文人物性格、冲突线索及所给两段首句的逻辑衔接与合理推进**、语言风格协同度、丰富度与准确性、词数 $\ge 130$ 词（过少扣分）。严重抄袭原文或脱离两段首句主线强制降档（一般不超过二档 10 分）。
- **手写视觉痛点与 VLM 常见翻车**：
  - 全英文手写连笔涂抹导致 OCR 碎片化；模型容易仅凭“表面词汇高级（背诵模板句）”给高分而忽略内容与前文首句脱节（典型“套作高分”漏洞）。
- **与衡准设计对齐**：
  - 归属范式：**`holistic_banded`**（挂接应用文/读后续写双维度子矩阵）。
  - 提示词明确引入「内容要点 / 续写首句衔接与剧情自洽（硬门槛） + 词汇语法丰富准确 + 篇章连贯」四维度；若“续写逻辑与给定首句断层”触发 `band_cap`（最高锁定三档上限）。
  - 本地文本统计器对模型转录文本做词数与拼写错误初筛，边界词数（如 `55–65` 词或 `125–135` 词）自动触发人工复核标记。

---

### 3.7 历史（高中 / 初中）

#### （1）材料解析、比较与影响类简答题
- **考场阅卷尺度与测量要求**：
  - 高考历史答案严格切分为两大来源：**「根据材料……概括」**（必须从题干材料提炼抽象，大段原封不动机械照抄扣分或不给分，但允许同义归纳）与**「结合所学知识……」**（必须调动对应时空坐标下的核心史实、制度与阶段特征，时空错乱直接 `0` 分）。同时普遍采用「给出 5–6 个要点，任答 3 点得满分 6 分（`any_k_cap`）」。
- **手写视觉痛点与 VLM 常见翻车**：
  - 考生“大水漫灌式”抄满答题区，VLM 只要看见里面夹杂一两个相关词就轻易给满；或将不同历史时期的事件张冠李戴（如把洋务运动错写成戊戌变法举措）。
- **与衡准设计对齐**：
  - 归属范式：**`rubric_keypoint`** + `scoringAggregation: "any_k_cap"`。
  - 每个采分点显式声明属性 `sourceRequirement: "from_material" | "from_knowledge" | "combined"` 与 `antiVerbatimCopy: true`（反大段机械照抄）；`SubjectPack("history")` 内置「时空朝代/专有名词硬校验公理」，若史实朝代错位不得给分。

#### （2）开放性历史小论文 / 观点论述题（12 分）
- **考场阅卷尺度与测量要求**：
  - 典型三段式结构赋分（**混合范式**）：
    1. **论题 / 观点（0–2 分）**：必须有明确可辩护的中心判断句（只写“论中西方交流”这类宽泛标题最多得 1 分或 0 分）；
    2. **史实论证与阐述（0–8 分，分档或按史论结合组数给分）**：必须实现**“史论结合”**——至少 2 个独立维度/时期的具体史实 + 围绕论题的因果阐释（只堆砌史实无分析最多给 2–3 分；只空喊理论无具体史实最多给 2 分）；
    3. **结论 / 升华（0–2 分）**：首尾呼应并上升至历史规律/时代意义（简单重复开头不给升华分）。
- **与衡准设计对齐**：
  - 归属范式：**`holistic_banded`（主体） + `rubric_keypoint`（结构硬要件）混合架构**。
  - 建标将小论文拆为 `论题明确度`、`多维史论结合论证`、`总结升华与逻辑表达` 三个子区块：对论证部分实行分档矩阵，同时设置硬性扣分门禁（如无明确论题时论证分封顶、纯史实罗列不超及格档），通过锚卷校准快速统一各备课组宽严尺度。

---

### 3.8 思想政治（高中 / 初中）

#### （1）模块限定型材料分析主观题
- **考场阅卷尺度与测量要求**：
  - 政治阅卷最具刚性的两条铁律：
    1. **知识模块边界硬隔离**：题目明确要求“运用《经济与社会》知识”或“运用《哲学与文化》辩证法知识”时，考生即使长篇大论写对唯物史观或法律条款，**跨模块原理一分不给**！
    2. **“教材核心原理术语 + 结合材料分析”双层绑定**：只默写教材原话不联系材料情境，该点最多得一半分（例如 3 分点只给 1–2 分）；只抄材料大白话缺乏政治学科主干概念术语，不给原理分。允许与参考答案等价的时政新表述或合理采意。
- **手写视觉痛点与 VLM 常见翻车**：
  - 通用 VLM 对“跨模块答题”不敏感，看到考生写了“发挥市场决定作用（经济）”去答“文化/政治题”，仍容易同情性给分。
- **与衡准设计对齐**：
  - 归属范式：**`rubric_keypoint`**（支持 `any_k_cap`）。
  - 在 `ScorePoint` 扩展 `requiredModuleScope`（如 `经济与社会` / `唯物辩证法` / `法律与生活`）与 `dualLayerBinding: true`（拆分为原理子分 + 析理子分，或配置“无原理/无材料半扣分规则”）。Stage 2 提示词由 `SubjectPack("politics")` 强声明：**越界模块原理零容忍判 `not_satisfied`**。

#### （2）辨析 / 评析与开放建言类主观题
- **考场阅卷尺度与测量要求**：
  - 辨析题要求先明确正误定性或辩证拆解（“该观点具有片面性/合理之处在于……不足之处在于……”），漏掉任一辩证侧面即扣半；涉及宪法法治、国家主权、社会公序良俗等价值判断题目存在明确政治合规红线。
- **与衡准设计对齐**：
  - 归属范式：**`rubric_keypoint`**。
  - 设定正反双侧辩证采分点；同时在 `SubjectPack("politics")` 挂载**价值红线守卫**：当检测到考生作答存在严重价值导向偏差或敏感表述争议时，强制标记 `needs_review` 交由教师本人裁决，系统严禁代为终局裁定。

---

### 3.9 地理（高中 / 初中）

#### （1）自然地理过程成因与人文地理区位/措施分析
- **考场阅卷尺度与测量要求**：
  - 自然地理（地貌演化、气候成因、水循环）严格考查**完整物理-地理因果链条**（例如冷暖气流交汇 $\to$ 抬升冷却凝结 $\to$ 降水，缺关键环境前提扣分）；
  - 人文地理（农业/工业区位、城市化措施）重在**“自然要素（地形/气候/水源/土壤）+ 社会经济要素（市场/交通/政策/技术）”多维覆盖**，且必须**结合题目所给区域经纬度、等高线或统计图具体特征落地**，严打“死背万能区位模板却与图中荒漠/高原特征矛盾”的空洞套作。
- **与衡准设计对齐**：
  - 归属范式：**`rubric_keypoint`**（支持 `any_k_cap`）。
  - 输入强关联原题区域地图/统计图；`SubjectPack("geography")` 要求每个采分点标注「图内依据锚点（如“读等高线可知西部地势高”）」或完整因果链环节。

#### （2）地理读图计算填空与地理作图
- **考场阅卷尺度与测量要求**：
  - 填空包括时区区时计算（`14:00` / `20时` 格式等价）、正午太阳高度角、经纬度坐标（注意东/西经 `E/W` 与南/北纬 `N/S` 符号不可缺省）、相对高差区间（`(400, 600)` 米）；
  - 作图包括等值线补绘（弯曲方向与凸高为低/凸低为高规律）、地形剖面图（起止高程与关键鞍部/陡崖走势）、风向/洋流流向箭头与晨昏线绘制。
- **与衡准设计对齐**：
  - 读图计算归 **`atomic_blank`**（数学区间 + 时间/经纬度格式化校验器）；地理作图归 **`visual_diagram`**（将原题底图与考生手绘线条对齐，逐项检验弯曲方向、起止高程及箭头朝向）。

---

### 3.10 高校理工科与通识课程拓展

紧扣 [科研及商业化路线图](research-and-commercialization-roadmap.md#L90) 中“本土化 AI-Native Gradescope”定位，面向《大学物理》《微积分/高等数学》《线性代数》《概率论与数理统计》《电路分析》《理论力学》《数据结构与算法手写伪代码》做针对性扩展：

- **批改要求差异**：
  - 出现微积分极限/积分/级数收敛证明、矩阵初等行变换/秩/特征值特征向量、复数相量与相量图、手写伪代码/时间复杂度分析；多页长推导作业极为普遍（2–4 页/题）。
- **与衡准设计对齐**：
  - 大部分归入 **`stepwise_derivation`**（结合 `process_required` 证明策略与 `best_of_paths`）；电路相量图与数据结构树/图遍历作图归入 **`visual_diagram`**。
  - 在 `SubjectPack("university_stem")` 中，通过本地无外网容器挂载 **Python `SymPy + Pint` 微服务**（作为 `SubjectVerifierPlugin` 的异步增强实现），将符号等价验证从初等代数平滑扩展至求导、不定/定积分（含常数 $C$ 处理）、矩阵运算与复数相量，无缝承接现有多页上传与学号绑定体系。

---

## 第四章：全学科统一目标架构与衡准现有模块精确对齐方案

### 4.1 整体分层架构图

```mermaid
flowchart TD
    IN["输入层: 网阅多图采集 / 本地整卷切图 / 学生Web交卷"] --> REG["模板契约 Rubric v3 (subject + gradeLevel + gradingParadigm)"]
    REG --> SP["SubjectPack 注册中心 (Prompt公理 / 本地验证器 / 渲染扩展 / 学情维)"]
    REG --> ROUTE{"按评分范式路由 (L1 Assessment Paradigms)"}

    ROUTE --> P1["atomic_blank (客观短空/选填/默写/拼写/化学式)"]
    ROUTE --> P2["stepwise_derivation (计算推导/数学证明/多解取高)"]
    ROUTE --> P3["rubric_keypoint (文综/生物/语文翻译简答/封顶累加)"]
    ROUTE --> P4["holistic_banded (语英大作文/小论文/锚卷定档)"]
    ROUTE --> P5["visual_diagram (实验作图/有机结构式/几何地理图)"]

    SP -.注入领域公理与校验插件.-> P1
    SP -.注入领域公理与校验插件.-> P2
    SP -.注入领域公理与校验插件.-> P3
    SP -.注入领域公理与校验插件.-> P4
    SP -.注入领域公理与校验插件.-> P5

    P1 & P2 & P3 & P4 & P5 --> KERNEL["L0 通用视觉取证与反洗白内核 (visualComposer + inkReconciler)"]
    KERNEL --> ENGINE["广义确定性计分引擎 server/gradingEngine.ts"]
    ENGINE --> LEDGER["不可变分片账本 & 原图坐标证据链"]
    ENGINE --> ANALYTICS["L1通用测量统计 + L2学科教研诊断报告"]
```

### 4.2 五大评分范式（`GradingParadigm`）编排矩阵

| 评分范式 | 适用题型范围 | Stage 1 零先验感知策略 | 快速通道准入条件 | 计分聚合模式 | Stage 3 仲裁与复核升级触发条件 |
|---|---|---|---|---|---|
| **`atomic_blank`** | 单/多空选填、古诗文默写、英语拼写、化学式/方程式 | **强制开启**，字符级盲读 + 印刷框定位 | 零涂改 + 高置信度 + 本地确定性校验器精确命中（仅非作图空） | `sum_points`（支持零容错一票否决） | 既有 7 项触发器（抗洗白、先验翻转、候选冲突、空切、风险、选项域异常/像素斜线、低置信度） |
| **`stepwise_derivation`** | 数理化计算大题、遗传推导、数学/物理证明题 | 区域定位 + 逐行墨迹分层（`inkRowBands` 回填） | 仅 `finalAnswerPolicy="full_credit"` 且双阶段全对时走满分审计 | `sum_points` 或 `best_of_paths`（`process_required` 禁终值短路） | 过程点 `unreadable`、证明前置条件缺失疑点、未闭合公式行与涂改覆盖 |
| **`rubric_keypoint`** | 史政地主观分析、生物机理/实验设计、语文翻译与简答 | **去标答段落转录**（隐藏参考要点，逐句分条转录并定位区块） | 仅纯空白卷 1 步 `0` 分快退 | `sum_points` 或 `any_k_cap`（任答 $K$ 点封顶） | `keypoint_hallucination_audit`（采信依据在原文找不到）、跨模块越界疑点、低可读性手写段落 |
| **`holistic_banded`** | 语文 800 字作文、英语应用文/读后续写、历史小论文 | **关闭逐字盲读**（防长文打爆 Token）；直评提取主旨、提纲、优劣句锚点与估计字数 | 仅纯空白卷快退；其余必须完成锚卷标尺参照 | `band_matrix` + `GlobalDeductionRule`（字数/标题/错别字） | `band_score_inconsistency`（分数越出所选档位）、`word_count_threshold_audit`（压线字数）、疑似离题/敏感表述强制 HITL |
| **`visual_diagram`** | 物理作图、化学键线/装置、数学函数辅助线、遗传图解、地理作图 | 显式 `diagram` 模态，输出结构化图形要素清单 | 无本地快退，必须双视野对照原题底图完成要素核对 | `sum_points`（逐 `diagram_feature` 要素校验） | 禁用选择题斜线滤镜；图形框裁切掉坐标轴/关键端点、连线涂改交叉难辨 |

### 4.3 跨端核心数据契约演进（`shared/types.ts` & `server/schemas.ts`）

为严格保证现有 14 套物理模板及 `.data/history-records/<templateId>.json` 零迁移成本，所有新字段一律设为可选或带向后兼容默认值（`confirmed` 兼容性路径）：

```ts
// 建议增量扩展至 c:\Users\Yumemizuki\Documents\ChatGPT\改卷系统\shared\types.ts

export const SUBJECT_IDS = [
  "physics",
  "math",
  "chemistry",
  "biology",
  "chinese",
  "english",
  "history",
  "politics",
  "geography",
  "university_stem"
] as const;
export type SubjectId = typeof SUBJECT_IDS[number];
export const DEFAULT_SUBJECT_ID: SubjectId = "physics";

export const GRADE_LEVELS = ["middle", "high", "university"] as const;
export type GradeLevel = typeof GRADE_LEVELS[number];

export const GRADING_PARADIGMS = [
  "atomic_blank",
  "stepwise_derivation",
  "rubric_keypoint",
  "holistic_banded",
  "visual_diagram"
] as const;
export type GradingParadigm = typeof GRADING_PARADIGMS[number];

export const SCORING_AGGREGATION_MODES = [
  "sum_points",
  "any_k_cap",
  "best_of_paths",
  "band_matrix"
] as const;
export type ScoringAggregationMode = typeof SCORING_AGGREGATION_MODES[number];

export type ScorePointType =
  | "formula"
  | "substitution"
  | "result"
  | "proof_step"
  | "keypoint"
  | "diagram_feature"
  | "rubric_dimension"
  | "text";

export interface BandDefinition {
  bandId: string;
  label: string;           // 如 "一类文" / "第五档"
  minScore: number;
  maxScore: number;
  criteriaSummary: string;
  anchorDescriptors?: string[];
}

export interface GlobalDeductionRule {
  id: string;
  kind: "word_count_shortfall" | "missing_title" | "typo_per_char" | "off_topic_cap" | "custom";
  description: string;
  /** 如 word_count_shortfall: { minWords: 800, stepWords: 50, deductPerStep: 1, floorCapWords: 400, floorCapMaxScore: 20 } */
  params?: Record<string, number | string | boolean>;
  maxDeduct?: number;
}

export interface AlternativeSolutionPath {
  pathId: string;
  title: string;           // 如 "路径A：几何法" / "路径B：空间向量法"
  scorePointIds: string[];
}

// 扩展 SubquestionRubric（向后兼容旧物理字段）
export interface SubquestionRubricV3Extension {
  scoringAggregation?: ScoringAggregationMode; // 默认 "sum_points"
  pointCapCount?: number;                      // any_k_cap 时允许计分的最多要点数 K
  alternativePaths?: AlternativeSolutionPath[];// best_of_paths 互斥路径分组
  bandDefinitions?: BandDefinition[];          // holistic_banded 分档矩阵
  globalDeductions?: GlobalDeductionRule[];    // 作文字数/标题/错别字全局扣分
  literalMatchPolicy?: "strict_literal" | "semantic_or_math" | "case_sensitive_literal";
  choiceDomainPattern?: string;                // 如 "^[A-G]{1,5}$" 或 "^(T|F)$"
  requiredModuleScope?: string;                // 政治/历史知识模块边界声明
}

// 扩展 Rubric（向后兼容旧物理模板：缺省自动映射）
export interface RubricV3Extension {
  subject?: SubjectId;                         // 缺省视为 "physics"
  gradeLevel?: GradeLevel;                     // 缺省视为 "high"
  gradingParadigm?: GradingParadigm;           // 缺省按 questionType: "small"->"atomic_blank", "large"->"stepwise_derivation"
  anchorCalibrationSamples?: Array<{
    sampleId: string;
    targetBandOrScore: string;
    rationale: string;
  }>;
}
```

**向后兼容兜底规范**：读取任意旧版模板时，通过统一规范化函数 `resolveRubricProfile(rubric)` 推导 `subject = rubric.subject ?? "physics"`、`gradingParadigm = rubric.gradingParadigm ?? (rubric.questionType === "small" ? "atomic_blank" : "stepwise_derivation")`，不破坏任何旧测试夹具或分片历史账本。同时在 `server/schemas.ts`（L115 `rubricGenerationSchema` 与 L770 `rubricJsonSchema`）放开 `finalAnswerPolicy` 为 `["full_credit", "process_required"]`，并在 `server/workflows.ts`（L822、L853、L1000、L1382）改为读取题目推导或教师确认后的策略而非强写 `"full_credit"`。

### 4.4 后端确定性计分权威升级（`server/gradingEngine.ts`）

针对 `server/gradingEngine.ts` 进行精准外科手术升级，确保全学科下「模型出证据与局部状态，后端算数学总分」铁律不变：

1. **修复终值短路开关（L297）**：
   - 将当前硬编码 `const grantsFullCredit = finalAnswerStatus === "correct";` 修正为：
     `const grantsFullCredit = subquestion.finalAnswerPolicy === "full_credit" && finalAnswerStatus === "correct";`
   - 当 `finalAnswerPolicy === "process_required"`（数学证明题、物理推证题、所有 `rubric_keypoint` 与 `holistic_banded` 题型）时，即使 `finalAnswerStatus === "correct"` 也**绝不短路满分**，严格按过程采分点或分档规则累计得分。
2. **四种聚合数学模型确定性实现**：
   - **`sum_points`（默认）**：各评分点得分直接累加，上限为 `subquestion.maxScore`。
   - **`any_k_cap`（任答 $K$ 点封顶）**：对独立采分点按 `awardedScore` 降序排列，仅取前 `pointCapCount`（或累计至 `subquestion.maxScore`）封顶截断，防止考生列出 6 条拼凑分超出小问满分（被截断的点在 `scoringDisposition` 记为 `capped_by_any_k_rule`，保留完整审计）。
   - **`best_of_paths`（互斥多解法取高分）**：按 `alternativePaths` 分组各自求和，确定性取最高得分路径为主计分路径；公共基础得分点可声明在所有路径外叠加；其余路径保留 `auditOnly` 记录。
   - **`band_matrix`（分档矩阵 + 全局扣分）**：
     - 检查模型选定的 `selectedBandId` 与各维度得分之和 $S_{\text{raw}}$ 是否落在对应 `BandDefinition` 的 `[minScore, maxScore]` 区间内；
     - **边界一致性硬拦截**：若模型选择“二类文（43–50 分）”但各维相加为 `38` 分或 `53` 分，后端**绝不默许越界值**，立即标记 `requiresReview = true` 写入 `band_score_inconsistency` 转人工核对；
     - 在合规区间内，确定性叠加 `GlobalDeductionRule`（如 `word_count_shortfall` 按字数差阶梯扣分、`missing_title` 扣 2 分、`typo_per_char` 按每字 1 分且封顶 `maxDeduct = 3`），以及若存在 `floorCapWords`（如作文不足 400 字直接封顶四类文上限）执行硬上限截断：
       $$S_{\text{final}} = \max\Big(0, \min\big(\text{cap}_{\text{word}}, S_{\text{raw}} - \sum \text{GlobalDeductions}\big)\Big)$$

### 4.5 NextGen 视觉取证内核与反洗白仲裁扩展（`server/nextgenGrading/`）

保留 `NextGen` 的五层墨迹分层、`Lanczos3` 双视野制图与单向反洗白核心，做三项按范式适应化升级：

1. **三级感知粒度控制（`server/nextgenGrading/index.ts`）**：
   - **L1 字符/短句零先验盲读**（`atomic_blank` + `visual_diagram`）：完全隐藏参考答案，保留 `4x` 像素微距与同卷笔迹校准拼版。
   - **L2 行带/段落去标答转录**（`stepwise_derivation` + `rubric_keypoint`）：隐藏具体公式答案与采分点，逐行或逐条忠实转录学生作答并回填坐标锚点。
   - **L3 锚点直评跳过逐字盲读**（`holistic_banded`）：800 字大作文与英语长文关闭 Stage 1 全量 `inkSegments` 转录，直接将多页拼接整图 + 教师锚卷样本送入直评，提取关键优劣句与错别字锚点坐标、估计字数与维度得分，避免单篇爆出万字输出截断。
2. **视觉制图器扩展（`server/nextgenGrading/visualComposer.ts`）**：
   - 新增 `paperStyle: "blank" | "lined" | "grid_800" | "four_line_english"` 参数：面对语文 800 字方格纸或英文四线三格时，关闭基于纯白投影波谷的自动紧缩裁切（防止印刷格线形成均匀噪声干扰前景掩码），必要时对红/绿印刷格线做色度通道减弱（保留蓝黑/碳素手写墨迹）。
   - 支持 **多页作文拼接图生成**（在智学网或本地传回 2 页作文图时，按纵向/横向拼接并保留页码边界坐标系回溯映射）。
   - 将第 74 行硬编码选择题正则 `/^[A-F]{1,6}$/i` 替换为读取 `subquestion.choiceDomainPattern ?? "^[A-F]{1,6}$"`，无缝支持英语七选五 `A-G` 与判断题 `T/F`。
3. **冲突仲裁扩展（`server/nextgenGrading/inkReconciler.ts`）**：
   - 保留现有 7 项冲突触发器（`anti_washout`、`prior_anchor_flip`、`score_sensitive_ambiguity`、`crop_truncation`、`judge_uncertain_or_risk`、`stroke_alteration_audit`、`low_confidence_review`）；
   - 新增 3 项跨学科确定性仲裁/复核触发器：
     - `keypoint_hallucination_audit`：在 `rubric_keypoint` 范式中，Stage 2 声称某要点满足但给出的 `evidenceQuote` 与 Stage 1 转录原文字符串相似度过低且非空白，自动触发 Stage 3 复核，严防模型在长段文字里幻觉“脑补出采分句”；
     - `band_score_inconsistency`：作文分档名称与子维累计分不在同一 `[minScore, maxScore]` 区间，立即置 `requiresHumanReview = true`；
     - `word_count_threshold_audit`：作文字数估计落入硬扣分临界区间（如语文 `770–810` 字、英语应用文 `55–65` 词、读后续写 `125–135` 词），在边缘区间触发人工复核提示。

### 4.6 可插拔学科包（`SubjectPack` Registry）与提示词分层装配

在 `shared/subjectPacks/` 下建立单一真源的学科注册中心，将目前散落于 `shared/modelPrompts.ts`、`server/physicsAnswerEquivalence.ts` 和 `shared/learningAnalyticsTypes.ts` 的单科逻辑抽离为标准契约：

```ts
export interface SubjectVerifierPlugin {
  subject: SubjectId;
  verifyAtomicAnswer: (params: {
    studentExpr: string;
    rules: readonly FinalAnswerRule[];
    subquestion: SubquestionRubric;
  }) => Promise<SymbolicPrecheckSummary> | SymbolicPrecheckSummary;
}

export interface SubjectPack {
  id: SubjectId;
  displayName: string;
  supportedParadigms: readonly GradingParadigm[];
  /** 仅 300~500 字高纯度学科第一性原理公理，按范式索引，严禁含单题案例补丁 */
  promptAxiomsByParadigm: Partial<Record<GradingParadigm, string>>;
  /** 默认的学科高频错字/单位/符号集配置 */
  defaultLiteralPolicy?: "strict_literal" | "semantic_or_math";
  verifierPlugin: SubjectVerifierPlugin;
  /** 渲染参数：如是否启用 KaTeX mhchem、纯文本是否关闭公式启发式猜测 */
  rendererPolicy: {
    enableMhchem: boolean;
    autoDetectInlineFormula: boolean;
  };
  /** 批后学情专属能力维与错误归因分类器 */
  analyticsTaxonomy: {
    competencies: ReadonlyArray<{ key: string; label: string }>;
    lossCategories: ReadonlyArray<{ key: string; label: string }>;
    classifySubquestionLoss?: (ctx: SubjectLossClassifyContext) => string;
  };
}
```

#### 四大核心确定性验证插件设计（下沉至本地代码，绝不交给大模型心算）

1. **`PhysicsVerifierPlugin`（既有资产包装）**：直接封装 `server/physicsAnswerEquivalence.ts` 与现有 `symbolicEvaluator.ts`（矢量方向、做功主体、有效数字与无理点探针）。
2. **`MathVerifierPlugin`（拓展符号探针 + 容器化 `SymPy`）**：
   - 在 `symbolicEvaluator.ts` 解除 `[,，;；、≠≈<>≤≥±∓]` 的一刀切拦截，新增「区间/集合/不等式/向量坐标/多解无序集合」归一化解析器；
   - 对接 [科研及商业化路线图](research-and-commercialization-roadmap.md#L126) 规划的本地无外网 `SymPy` 容器服务，负责不定积分/导数/三角恒等式/矩阵特征值与秩的确定性等价校验。
3. **`ChemistryVerifierPlugin`（纯 TS 化学用语与守恒解析器）**：
   - **原子与电荷守恒校验**：按元素周期表符号词法切分化学方程式左右两端的物质、化学计量系数、角标与电荷上标（如 `Fe^{3+}`、`SO_4^{2-}`），确定性验证各元素原子总量及净电荷两边是否严格相等；
   - **条件/符号/热化学核对**：比对 `=` / `\rightleftharpoons`、`↑/↓`、聚集状态 `(s)/(l)/(g)/(aq)` 与 `\Delta H` 正负号及与系数的等比例缩放关系；
   - **高频化学错别字词典**：对 `酯/脂`、`铵/氨`、`苯/笨`、`酚/份`、`醛/全`、`坩埚/甘锅` 等触发硬性一票否决。
4. **`LanguageLiteralVerifierPlugin`（语文/英语字形与拼写校验器）**：
   - **语文 `strict_literal`**：支持去标点开关、异体字受控等价表（如受控版本差异），任一非受控汉字差异直接标 `contradictory`（禁止软性包容错别字）；
   - **英语拼写与选项校验**：支持 `caseSensitive`、英美拼写等价表（如 `color/colour`、`center/centre`、`analyze/analyse`）、选项域动态扩展至 `[A-G]`，同时屏蔽物理单位与科学计数法提取误报。

#### 提示词分层装配机制（守住 `llm-autograding-cot-empirical-lessons.md` 定律 7）

升级 `shared/modelPrompts.ts` 中的 `getBuiltInSystemPrompt(routeKey, context)`：
- **底层不变通用核心（约 600 字）**：仅保留已由 55 条 CoT 实证检验过的通用公理——五层空间墨迹分离规则、严禁按标答洗白错答、得分不变性早停（确认答错不反推错因）、JSON 零认知失谐编码契约。
- **动态按需注入块（300–500 字）**：根据模板的 `(gradingParadigm, subject)` 从 `SubjectPack.promptAxiomsByParadigm` 仅抽取当前任务所需的单科单范式公理进行拼装。**严禁同时向模型注入其他 8 门学科的规则**，从根源上避免上下文干扰与规则冲突消耗思考 Token。

### 4.7 建标、定标、渲染、批后学情与网阅全栈对齐

1. **建标与「试批改 5 份 + 校准」双模式演进**：
   - `rubric_structure_vision` / `rubric_structure_text` 路由增加 `subject` 与 `gradingParadigm` 入参，建标界面（`src/DesktopApp.tsx`）提供学科与范式选择器（默写/选填、计算推导、几何证明、材料要点、作文分档、实验作图）。
   - 复用现有工作台「先试批改 5 份（`pauseAfterCount: 5`）」与 `POST /api/templates/:id/calibrate-rubric` 机制：理科模式下提炼合法等价解法与精度锁定；**文科主观题与作文模式下升级为「锚卷与尺度校准（Anchor Calibration）」**——抽查首批 5 份实卷后，教师标定一/二/三类文样本分档或微调采意宽松度，生成新的锁定版本 `Rubric`。
2. **公式渲染与协议扩展**：
   - 安装 `katex/contrib/mhchem` 至前端渲染组件（`src/Formula.tsx`、`src/analytics/PedagogicalMathProse.tsx` 与 `src/analytics/HandoutExporters.ts`）；
   - 扩充 `shared/formulaProtocol.ts` L91 转义修复正则，补充 `\rightleftharpoons`、`\rightarrow`、`\leftrightarrow`、`\to`、`\top`、`\triangle`、`\cup`、`\cap`、`\neq`、`\forall`、`\exists`；
   - `src/math.ts` L7 的 `isLikelyFormula` 接收 `SubjectPack.rendererPolicy.autoDetectInlineFormula` 标志：英语与语文纯文本模式下只渲染显式 `$...$` / `$$...$$` 包裹的表达式，彻底杜绝普通英文连字符单词或段落编号被误吞空格。
3. **批后学情诊断体系泛化（`shared/learningAnalyticsTypes.ts` & `server/learningAnalytics.ts`）**：
   - **完全保留 L1 通用测量学引擎**：样本数、均分、中位数、标准差、难度 $P$、区分度 $D$、分数段分布、各小问/采分点达成率及匿名原图红框投屏包 100% 跨学科复用；
   - **插件化能力维与失因归类**：将 `PHYSICS_COMPETENCY_KEYS` 抽离到物理包，由各 `SubjectPack.analyticsTaxonomy` 提供专属能力维（如数学「分类讨论完整性/逻辑推演严谨性」、化学「守恒思想/物质结构推断」、语文「审题立意/实词迁移」、文综「时空定位/史料提炼/原理与材料双层耦合」）；
   - **非短答题聚类形态升级**：对 `rubric_keypoint`（材料主观题）按**「高频漏失采分点组合（如“只答原理未联材料”）」**聚类；对 `holistic_banded`（作文）输出**「各档位人数分布 + 字数/错别字/缺题扣分统计 + 各档匿名范文/典型偏题病文原卷高亮投屏」**。
4. **网阅站点适配器多图与多框扩展（`electron/plugins/zhixueAdapter.ts` & `zhixueLogic.ts`）**：
   - **多图采集合并**：升级 `zhixueAdapter.ts` 的 `answerImage`（L100）逻辑，支持检测作答区内的多页翻页/多张连续答卷 `<img>` 列表（常见于语文作文双面扫描或数学长题多区扫描），按有序排列下载并合成带页序标记的多图阵列或纵向拼接图；
   - **多打分框映射写分**：放宽 `zhixueLogic.ts` L36 的 `fields.length !== 1` 限制，参考现已具备多框匹配能力的 `ruiyaLogic.ts`（`canonicalSubquestions`）设计，在 `zhixueLogic.ts` 新增多框评分项对齐逻辑（支持作文分维度框或分小问框按序/按标题映射回写，写分前同样逐框执行三重 `assertSameAnswer` 防串卷校验）。

---

## 第五章：分阶段实施路线图、里程碑交付物与量化验收门禁

为严格控制回归风险与模型基准测试开销，建议分 **4 个里程碑（M1–M4）** 滚动推进。所有量化验收指标在实卷未完成双盲采样前标记为目标门槛（`unknown` 待实测基准）：

### M1：通用契约、计分权威解耦与物理基线保真（预计 2 周）
- **核心目标**：完成 L0/L1/L2 核心架构重构，修复 `grantsFullCredit` 短路漏洞，零回归通过现有全部物理单测与 NextGen 基准集。
- **关键改造文件**：
  - `shared/types.ts`、`shared/subjectPacks/`（注册 `SubjectPack("physics")`）、`shared/modelPrompts.ts`（抽离通用核心 + 物理公理包）；
  - `server/schemas.ts`、`server/workflows.ts`、`server/gradingEngine.ts`（落实 `finalAnswerPolicy === "process_required"`、`any_k_cap`、`best_of_paths`、`band_matrix`）；
  - `server/nextgenGrading/inkReconciler.ts`、`visualComposer.ts`、`index.ts`（动态选项域正则、范式路由支持）。
- **必须补齐单测**：`gradingEngine.test.ts` 新增 `process_required` 证明题防满分短路测试、`any_k_cap` 封顶截断测试、`best_of_paths` 互斥路径取极大测试、`band_matrix` 区间越界拦截测试；`rubric` 旧格式自动映射兼容测试。
- **验收门禁**：`npx tsc -b`、`npx tsc -p tsconfig.server.json`、`npx tsc -p tsconfig.electron.json` 与 `npx vitest run` 全部 `Exit Code 0`；既有物理 NextGen 基准集得分与触发率 0 退化（`confirmed` 基线守恒）。

### M2：第一梯队落地 —— 数学、化学与高校理工扩展（预计 3–4 周）
- **核心目标**：打通数理化大理科闭环，解决证明题、数学集合区间、化学方程式与 `mhchem` 渲染、高校 `SymPy` 微服务接入。
- **关键改造文件**：
  - `shared/subjectPacks/mathPack.ts`、`chemistryPack.ts`、`universityStemPack.ts`；
  - `server/nextgenGrading/symbolicEvaluator.ts`（区间/集合/向量坐标归一化与多点探针）；
  - 新增 `server/verifiers/chemistryEquationParser.ts`（纯 TS 原子与电荷守恒解析器）；
  - `package.json`、`src/Formula.tsx`、`shared/formulaProtocol.ts`（接入 `mhchem` 与化学/数学 JSON 转义保护）。
- **验收门禁（目标门槛 `unknown` 待建双盲集评测）**：
  - 数学证明题（`N >= 50` 含只抄结论干扰样本）：误触发终值满分率为 **`0%`**；数学/化学选填 QWK $\ge 0.90$；化学配平缺漏及高频错字拦截召回率 $\ge 95\%$。

### M3：第二梯队落地 —— 语文/英语客观字词默写拼写 & 生物/地理客观填空（预计 2–3 周）
- **核心目标**：以极小改动打穿“AI 脑补洗白错别字/漏字母”的强刚需场景，打造全校口碑爆款。
- **关键改造文件**：
  - `shared/subjectPacks/chinesePack.ts`、`englishPack.ts`、`biologyPack.ts`、`geographyPack.ts`；
  - 新增 `server/verifiers/languageLiteralVerifier.ts`（汉字逐字零容错 + 异体字白名单 + 英语大小写/英美拼写等价 + 生物化学高频错字库）；
  - `src/math.ts`（按学科作用域屏蔽 `isLikelyFormula` 英语/中文误判）。
- **验收门禁（目标门槛 `unknown`）**：
  - 在包含形近错别字/字母漏写的语文默写与英语拼写专项难卷集（`N >= 100`）上，相比带标答单轮 VLM 直批，**标答脑补洗白假阳性率（Washout FPR）相对下降 $\ge 25.0\%$（显著跨档）**；客观空总 QWK $\ge 0.92$。

### M4：第三/四梯队落地 —— 文综/生物长主观 `rubric_keypoint`、语英作文 `holistic_banded` 与网阅多图多框（预计 4–6 周）
- **核心目标**：落地材料主观题采分、作文锚卷定档闭环、方格纸预处理、非短答题学情聚类以及智学网多图拼接与多框写分。
- **关键改造文件**：
  - `server/nextgenGrading/visualComposer.ts`（格子纸去网格滤波与多页拼接）、`inkReconciler.ts`（`keypoint_hallucination_audit`、`band_score_inconsistency`、`word_count_threshold_audit`）；
  - `server/learningAnalytics.ts` & `src/LearningAnalyticsPage.tsx`（失分要点共现聚类、档位分布与匿名范文/病文投屏）；
  - `electron/plugins/zhixueAdapter.ts`、`zhixueLogic.ts`（多图抓取与多分数框对齐写入）；
  - `server/index.ts`（配合商业化路线图引入队列机制解除 30 张单次图上限）。
- **验收门禁（目标门槛 `unknown`）**：
  - 文综材料分析题经 5 份样卷定标后，与双人专家均分 `MAE <= 1.2 分`（以 10 分题计），`QWK >= 0.80`；
  - 语/英作文定位为「锚卷辅助初评 + 风险分流」，在人工复核高风险/压线 15%–20% 样本后，整体与备课组复核一致性达标且不发生单题超时或 `maxOutputTokens` 截断。

---

## 第六章：全学科单位经济性（Unit Economics）与异构模型路由测算

基于 [科研及商业化路线图](research-and-commercialization-roadmap.md#L97-L114) 确立的异构混合路由定价模型，本节按五类评分范式横向推演跨学科单题次算力成本与人工替代效率。

### 6.1 观察数据与定量参数假设（`likely`）

- **单价假设**（沿用路线图已采纳的公开刊例价假设，方便同口径对比）：
  - Stage 1 / Stage 2 主力国产高性价比备案视觉模型：输入 **`2.0 元 / 百万 Tokens`**，输出 **`6.0 元 / 百万 Tokens`**；
  - Stage 3 深度冲突仲裁高阶推理模型：单次仲裁增量约 **`0.09 元 / 次`**；
  - 人工助教/教师精批基准时薪按 **`80 元 / 小时`** 折算；人工抽查系统标红高风险卷平均耗时 **`20 秒 / 份`**（折合 **`0.444 元 / 复核份`**）。
- **各范式 Token 与升级率参数假设（`likely`）**：
  1. **`atomic_blank`（单空或 3–4 空组图小题）**：Stage 1/2 消耗平均输入 `3,500` tok、输出 `700` tok；约 `35%` 纯净全对/空白卷可走 Stage 1 本地快退（仅 1 次调用），综合调用按 1.8 次计、输入合计 `6,300` tok、输出 `1,260` tok，触发 Stage 3 比例约 `10%`；人工基准耗时 `18 秒/题`（`0.400 元`），标红人工复核率 `5%`。
  2. **`stepwise_derivation`（数理化计算/证明大题）**：沿用路线图实证基线（输入 `6,000` tok、输出 `1,200` tok / 常规 2 轮调用已包入均值，Stage 3 触发率 `15%`）；人工精批 `90 秒/题`（`2.000 元`），标红人工复核率 `15%`。
  3. **`rubric_keypoint`（文综/生物材料大题）**：需附带长材料与多要点采分表，均值输入 `8,500` tok、输出 `1,600` tok，触发 Stage 3 原文核查比例 `15%`；人工精批 `75 秒/题`（`1.667 元`），标红复核率 `15%`。
  4. **`holistic_banded`（语文 800 字大作文 / 英语读后续写）**：因采用**锚卷参照直评并禁用 Stage 1 逐字盲读**，输入含多页拼接图与 3 份锚卷摘要约 `14,000` tok、输出结构化诊断评语约 `1,800` tok（单轮为主，`20%` 边缘卷触发深度复审 `0.09 元`）；人工批阅一篇高考作文平均 `120 秒`（`2.667 元`）；合规要求下标红/抽检人工复核率按 `25%` 计。
  5. **`visual_diagram`（作图与有机结构题）**：输入 `5,500` tok、输出 `1,100` tok，因结构精细 Stage 3 触发率 `20%`；人工基准 `45 秒/题`（`1.000 元`），复核率 `15%`。

### 6.2 数学计算式与跨范式成本对比表

单题次综合成本计算式：

$$\text{API 成本} = \frac{T_{\text{in}}}{10^6} \times 2.0 + \frac{T_{\text{out}}}{10^6} \times 6.0 + p_{\text{S3}} \times 0.09$$

$$\text{综合成本} = \text{API 成本} + p_{\text{HITL}} \times 0.444$$

| 评分范式 | 人工精批基准（元/题次） | 异构混合 API 裸成本（元/题次） | 叠加人工复核综合成本（元/题次） | 较人工基准绝对差值 $\Delta$（元） | 较人工基准相对降幅（%） | 差异显著性分级 |
|---|---:|---:|---:|---:|---:|---|
| **`atomic_blank`**（选填/默写/拼写） | `0.400` | `0.029`（`0.0202+0.0090`） | **`0.051`**（API `0.029` + 复核 `0.022`） | `-0.349` | **`-87.2%`** | 大幅提升 / 显著跨档 |
| **`stepwise_derivation`**（数理化大题） | `2.000` | `0.033`（`0.0192+0.0135`） | **`0.099`**（API `0.033` + 复核 `0.067`） | `-1.901` | **`-95.0%`** | 大幅提升 / 显著跨档 |
| **`rubric_keypoint`**（文综/生物大题） | `1.667` | `0.040`（`0.0266+0.0135`） | **`0.107`**（API `0.040` + 复核 `0.067`） | `-1.560` | **`-93.6%`** | 大幅提升 / 显著跨档 |
| **`holistic_banded`**（语英作文/论文） | `2.667` | `0.057`（`0.0388+0.0180`） | **`0.168`**（API `0.057` + 复核 `0.111`） | `-2.499` | **`-93.7%`** | 大幅提升 / 显著跨档 |
| **`visual_diagram`**（作图/结构式） | `1.000` | `0.036`（`0.0176+0.0180`） | **`0.102`**（API `0.036` + 复核 `0.067`） | `-0.898` | **`-89.8%`** | 大幅提升 / 显著跨档 |

> **客观定量结论（`likely`）**：在异构混合路由架构下，即使面对多页拼接与锚卷比对的 `holistic_banded`（大作文）范式，单题次 API 裸成本仍可控制在 **`0.057 元`** 以内；叠加 `25%` 的高比例人工抽复核后，综合成本 **`0.168 元`** 仍较纯人工精批（`2.667 元`）降低 **`93.7%`**（$\Delta = -2.499\text{ 元}$）。关键工程前提是**作文范式必须跳过 Stage 1 全量逐字盲读**；若对 800 字作文强行跑全量逐行盲读，输出 Token 将飙升 5–8 倍，不仅使成本劣化，更会直接引发长尾超时与输出截断。

---

## 第七章：核心风险矩阵与工程/合规缓解预案

| 风险项 | 严重等级 | 触发机理 | 硬性技术与业务缓解预案 |
|---|---|---|---|
| **R1. 标答脑补外溢到语文默写 / 英语拼写** | 极高 | VLM 语言先验在见答案时极易顺手补全缺笔汉字或漏字母单词 | 强制 `atomic_blank` 走 Stage 1 零先验盲读 + 本地 `strict_literal` 字形校验器；分歧/疑似笔画必进 `4x` 微距与同卷笔迹拼版 Stage 3 终审。 |
| **R2. 数学/物理证明题抄写题干结论误得满分** | 极高 | `gradingEngine.ts` L297 原短路规则不检 `finalAnswerPolicy` | M1 阶段首位修复 `grantsFullCredit` 条件；建标端检测证明类关键词自动锁死 `finalAnswerPolicy = "process_required"`，并加入不可逆单测保护。 |
| **R3. 800 字作文或长材料题 Token 爆表与格子纸波谷裁切错位** | 高 | 逐行转录长作文打爆 `maxOutputTokens`；800 字方格线破坏前景投影波谷 | `holistic_banded` 禁用逐字拆槽盲读；`visualComposer.ts` 对格子纸/四线三格关闭波谷紧缩裁切并弱化彩色格线通道。 |
| **R4. 文科主观题与作文地区尺度漂移及政治价值红线** | 高 | 同一道文科题在不同学校联考松紧尺度不一；敏感价值表述不适合作全自动定分 | 强制通过「先试批改 5 份 + 锚卷校准」由本校组长定标；作文及含价值导向争议政治题强制保留 HITL 人工放行门禁，对外绝不宣传“免人工终审全自动写分”。 |
| **R5. 化学键线式/有机结构式视觉幻觉与跨题型滤镜误伤** | 中高 | 键线式拐点与双键计数易错；物理选择题穿透斜线检测误伤几何/化学图 | `visual_diagram` 明确禁用选择题穿透斜线检测；提示词强制碳骨架数与四价饱和度结构化逐项自检；优先进入低阈值人工抽检队列。 |
| **R6. 网阅站点（智学网等）多图拼接与多框 DOM 变动** | 中 | 不同学科在智学网呈现双面扫描图或按分项设多个分数框 | M4 升级 `zhixueAdapter.ts` 多图拉取与 `zhixueLogic.ts` 多框映射，任何多框匹配失配或页面结构变异立即安全中止并禁止盲填总分。 |

---

## 第八章：附录 — 全学科 28 类主力题型与衡准设计一键对齐总表

| 学科 | 主力题型 | 评分范式 | 计分策略与聚合模式 | Stage 1 感知策略 | 本地确定性校验器 | 关键风险与拦截门禁 | L1 / L2 学情分析形态 | 梯队 |
|---|---|---|---|---|---|---|---|---|
| **数学** | 选择题（单选/多选） | `atomic_blank` | `full_credit` / `sum_points` | 字符盲读 + 涂改划除剥离 | 选项域正则校验 + 像素斜线筛查 | 划除 `C` 误拼 `D`；漏选/错选标红 | 选项分布 + `choice_omission/commission` | M2 |
| **数学** | 填空题（区间/集合/多解/向量） | `atomic_blank` | `full_credit` / `sum_points` | 字符盲读（含开闭括号槽位） | 数学区间/集合/向量坐标探针校验 | `(` vs `[` 端点歧义进 `4x` 微距仲裁 | 端点开闭误判/多解漏根聚类 | M2 |
| **数学** | 常规计算解答题（数列/概率/解析） | `stepwise_derivation` | `full_credit` + `best_of_paths` | 粗定位 + `inkRowBands` 逐行 | 多点数值与局部等价探针 | 多方法取高分防混加；分类边界查全 | 卡点步骤率 + 错步算式匿名投屏 | M2 |
| **数学** | 立体几何与代数证明题 | `stepwise_derivation` | **`process_required`** + `best_of_paths` | 逐行转录 + 同步原题辅助线图 | 前置定理三要素完整度校验 | **禁用终值满分短路**；防抄结论骗分 | 定理条件缺失矩阵（如漏线在面外） | M2 |
| **数学** | 函数图像与几何作图题 | `visual_diagram` | `process_required` + `sum_points` | `diagram` 模态结构清单 | 禁用选择题斜线滤镜 | 坐标轴保留；端点空实心 `○/●` 微距 | 作图要素达标率 + 原卷对比图 | M2 |
| **物理** | 选择/填空/实验仪器读数 | `atomic_blank` | `full_credit` + `precisionPolicy` | 字符盲读 + 五层墨迹分层 | `physicsAnswerEquivalence` + 探针 | 估读尾零；正负方向与做功主体语义 | 既有 9 维素养 + 12 类失因（基线） | M1 |
| **物理** | 实验描点作图与电路/光路图 | `visual_diagram` | `process_required` + `sum_points` | `diagram` 模态观测清单 | $\pm 0.5$ 分度格斜率/截距容差 | 禁止选择题斜线误伤 | 作图拟合失范统计 + 错图投屏 | M1 |
| **物理** | 多过程综合计算 / 物理关系推证 | `stepwise_derivation` | `full_credit`（计算）/ `process_required`（推证） | 粗定位 + `inkRowBands` | 量纲与等价物理建模校验 | 严禁错因侦探空转；推证禁抄结论 | 核心建模卡点率 + 等价巧解榜 | M1 |
| **化学** | 化学方程式（离子/电极/热化学） | `atomic_blank` | `full_credit` + `sum_points` | 字符盲读（禁止自动配平） | **化学原子/电荷守恒解析器** + `ΔH` 校验 | 不配平/漏条件/等号可逆号混淆拦截 | 配平/条件/符号三类独立失因 | M2 |
| **化学** | 专有名词、仪器与化学符号填空 | `atomic_blank` | `full_credit` + `strict_literal` | 字符盲读（偏旁部首聚焦） | 化学高频错别字一票否决词库 | `酯/脂`、`铵/氨`、`Co/CO` 进 `4x` 微距 | 错别字/规范书写高频错词排行 | M2 |
| **化学** | 有机结构简式、键线式与装置图 | `visual_diagram` | `process_required` + `sum_points` | `diagram` 模态（碳数/官能团清单） | 碳四价成键饱和度自检；禁斜线滤镜 | 官能团连接朝向反转；漏画苯环圆圈 | 官能团/骨架计数缺陷分布 | M2 |
| **化学** | 工艺流程与实验操作原因简答 | `rubric_keypoint` | `process_required` + `any_k_cap` | 去标答长段转录 | 专业术语硬核对 | 防止模板空话不落入具体离子/杂质体系 | 因果链缺环统计 + 失分要点组合 | M4 |
| **化学** | 滴定/热重/平衡常数定量计算 | `stepwise_derivation` | `full_credit` + `best_of_paths` | 逐行墨迹分层 | 数值等价 + 化学单位/有效数字校验 | 守恒法/差量法/三段式多路径取最高 | 算式列式正确率 vs 计算误差拆解 | M2 |
| **生物** | 核心概念与基因型填空 | `atomic_blank` | `full_credit` + `case_sensitive_literal` | 字符盲读 | 生物高频错字库 + 基因型大小写校验 | `斐/菲`、`拟核/拟和`；`X^B X^b` 上下标 | 错别字/基因型书写错误排行 | M3 |
| **生物** | 长句机理阐释与实验设计题 | `rubric_keypoint` | `process_required` + `sum_points` | 去标答长段转录 | 关键术语存在性核查 | 实验对照组缺失封顶；因果链断点拦截 | 因果链节点与对照规范达成矩阵 | M4 |
| **生物** | 遗传图解作图与系谱推导 | `visual_diagram` | `process_required` + `sum_points` | `diagram` 要素清点 | 图解要素（P/F/配子/比例/符号）清单 | 漏写配子或表现型固定扣分 | 图解规范漏项热力图 | M4 |
| **语文** | 古诗文名句默写与字词书写 | `atomic_blank` | `full_credit` + **`strict_literal`** | **字符级零先验盲读** | 逐字精确比对 + 异体字受控白名单 | **一字错全空 0 分**；阻断 VLM 古诗脑补 | 高频错别字原卷微距集锦 | M3 |
| **语文** | 文言文句子翻译 | `rubric_keypoint` | `process_required` + `sum_points` | 去标答逐句转录 | 实词命中与大意通顺度联动门槛 | 无关键词命中禁给通顺分 | 实词/句式采分点达成率矩阵 | M4 |
| **语文** | 现代文阅读与古诗词鉴赏简答 | `rubric_keypoint` | `process_required` + `any_k_cap` | 去标答分条转录 | `keypoint_hallucination_audit` 引用校验 | 5 份试评标尺校准；必须附原文摘录 | 高频漏失要点组合聚类 + 范答 | M4 |
| **语文** | 微写作与大作文（60 分） | `holistic_banded` | `process_required` + `band_matrix` | **跳过逐字盲读**；整图锚点直评 | 区间边界校验 + 字数/标题/错别字扣分 | 方格纸去网格滤波；**锚卷校准 + HITL** | 各档位分布 + 优劣句/病文投屏 | M4 |
| **英语** | 七选五 / 单选 / 完形客观框 | `atomic_blank` | `full_credit` | 字符盲读 | 动态域 `[A-G]` 正则 + 斜线筛查 | 7 选 5 字母溢出或划除拼接错觉 | 选项混淆矩阵 | M3 |
| **英语** | 单词拼写与语法填空 | `atomic_blank` | `full_credit` + `strict_literal` | **绝对上下文隔离零先验字符盲读** | 英美拼写等价表 + 大小写/词形比对 | 同卷字母校准拼版查 `a/o/u/n/e` 粘连 | 词形变换错误 vs 拼写漏字母聚类 | M3 |
| **英语** | 短文改错与微句翻译 | `atomic_blank` / `rubric_keypoint` | `process_required` + `sum_points` | 保留删除线与插入符 `^` 位置关系 | 修改符号-替换词二元组校验 | 禁止单纯忽略 `struck_out`（必须读旧新对比） | 语法错误类型达成率 | M3/M4 |
| **英语** | 应用文（15 分）与读后续写（25 分） | `holistic_banded` | `process_required` + `band_matrix` | 跳过逐字盲读；多图拼接直评 | 词数下限检测（`<60` / `<130` 词） | 续写偏离两段首句封顶三档；**HITL 终审** | 五档分布 + 高级句式/逻辑衔接诊断 | M4 |
| **历史** | 材料解析与比较原因简答 | `rubric_keypoint` | `process_required` + `any_k_cap` | 去标答长段转录 | `from_material` 反照抄比对 | 区分材料提炼与所学史实；朝代错位拦截 | “照抄材料未归纳”失因归类 | M4 |
| **历史** | 开放性历史小论文（12 分） | `holistic_banded` + `rubric_keypoint` | `process_required` + `band_matrix` | 分区定位（论题/论证/结论）直评 | 论题缺失硬限分上限 | 纯史实无分析降档；锚卷定标 | 论题明确度与史论结合达标分布 | M4 |
| **政治** | 模块限定材料分析 / 辨析评析题 | `rubric_keypoint` | `process_required` + `any_k_cap` | 去标答长段转录 | 模块边界校验 + 原理/材料双层绑定 | 跨模块答题 0 分；价值偏差强制 `needs_review` | “空背原理未联材料”/“越界”分布 | M4 |
| **地理** | 读图计算/地理作图/自然人文简答 | `atomic_blank` / `visual_diagram` / `rubric_keypoint` | `full_credit`（计算）/ `process_required`（作图与简答） | 按子题分别走字符、图形或段落模式 | 经纬度/区时/区间校验；禁斜线滤镜 | 强关联区域图文防空背模板；作图对齐底图 | 因果链断点 / 要素漏维统计 | M3/M4 |
| **高校理工** | 大学物理/微积分/线代/电路 | `stepwise_derivation` / `visual_diagram` | `full_credit` / `process_required` + `best_of_paths` | 多页自动绑定 + 逐行墨迹分层 | 无外网 **`SymPy + Pint`** 微服务 | 积分常数 `C`、矩阵秩、复数相量、多页防漏 | 高等数学/工程建模薄弱维报告 | M2/M4 |
