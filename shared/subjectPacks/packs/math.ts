import type { PikaSubjectPack } from "../types.js";

/**
 * Modular Pika subject pack for Mathematics (middle / high / university STEM alignment).
 * First-principles domain axioms only — zero single-problem patches.
 */
export const MATH_SUBJECT_PACK: PikaSubjectPack = {
  packVersion: "pika_v1",
  id: "math",
  displayName: "数学",
  coreAxiom: "数学阅卷严守等价表达客观核验、开闭区间端点与多解集合严谨区分、一题多解互斥路径择优计分（best_of_paths），以及立体几何与代数证明题前置定理条件完备性（强制 process_required，严禁抄写题干结论短路满分）。",
  supportedParadigms: ["atomic_blank", "stepwise_derivation", "visual_diagram"],
  defaultParadigmByQuestionType: {
    small: "atomic_blank",
    large: "stepwise_derivation"
  },
  defaultFinalAnswerPolicy: "full_credit",
  defaultScoringAggregation: "best_of_paths",
  promptAxiomsByParadigm: {
    atomic_blank: "数学选填严格区分开闭区间端点 () 与 []、有序坐标/向量元组与无序多解集合、周期解及其整数约束（k∈Z）；根式、分式、对数底变换、等价不等式与等价曲线方程允许数学等价转换。",
    stepwise_derivation: "数学解答题支持一题多解（平行路径按 best_of_paths 取最高分，严禁跨路径混加）；含参分类讨论须各分支有独立卷面算式锚点；立体几何与代数证明题强制 process_required，严核前置定理条件，抄写题干待证结论绝不短路给满分。",
    visual_diagram: "函数图像、几何辅助线与统计图表重点校验坐标轴刻度完整度、零点与极值点位置、单调凹凸性、渐近线趋势及端点空心/实心圆点（○/●），禁用选择题斜线滤镜。"
  },
  stageAxiomsByParadigm: {
    atomic_blank: {
      stage1Blind: "零先验精确转录开闭括号 () 与 []、集合大括号 {}、无穷号 ∞（勿与 8 混淆）、根号、对数底数、有序坐标逗号及周期解 k∈Z 声明；划除笔迹入 struck_out。",
      stage2Judge: "严格区分区间开闭端点、有序元组分量顺序、多解集合完整度、周期解最小周期与 k∈Z 约束及曲线方程等价；括号模糊触发微距仲裁，严禁按标答洗白错括号或漏根。",
      stage3Arbiter: "高倍微距核查圆括号 ( 与方括号 [ 的拐角笔画、∞ 与 8 闭合度、上下标与负号、多解漏写或划除痕迹，依客观笔迹果断裁定。",
      rubricBuild: "客观填空按一空一问拆分；涉及区间、集合、有序坐标、不等式或周期解时显式标注 mathAnswerKind 并列出等价写法。"
    },
    stepwise_derivation: {
      stage1Blind: "按阅读顺序逐行转录有效推导式、分类讨论边界、建系与法向量算式、归纳步骤及末行结论（含跨栏补写），划除块入 struck_out，严禁补写跳步。",
      stage2Judge: "多解法按 best_of_paths 互斥择优（禁跨路径叠分）；分类讨论须在卷面见各分支独立推导（禁由最终汇总结论倒推分类成立）；证明题按 process_required 逐项核查前置定理条件（如线面平行三要素 ⊄/⊂/∥、线面垂直两相交线、归纳法奠基与假设），抄结论绝不给满分。",
      stage3Arbiter: "对照整页与原题辅助线图核验上下标偏移（如 a_n 与 a_{n+1}）、分类边界（a=0/Δ=0）、证明前置条件缺失与涂改边界。",
      rubricBuild: "立体几何与代数证明题必须锁定 finalAnswerPolicy='process_required'，并在 scorePoints 填写 pointKind='proof_step' 与 requiredPremises；平行解法拆入 alternativePaths 并设 scoringAggregation='best_of_paths'。"
    },
    visual_diagram: {
      stage1Blind: "在 visualNote 逐项记录坐标轴刻度、零点与极值区间、单调凹凸性、渐近线趋势、端点空心 ○ 或实心 ● 及手绘辅助线位置。",
      stage2Judge: "结合原题底图逐项核验 diagram_feature 采分点；严禁用选择题穿透斜线规则误判几何辅助线或函数曲线。",
      stage3Arbiter: "保留完整坐标轴框架并微距复核端点空实心圆点、渐近线走向、辅助线标注及统计直方图高度。",
      rubricBuild: "作图题设为 visual_diagram 与 process_required，将关键零点、极值、空实心端点、渐近线或辅助线拆分为独立 diagram_feature 评分点。"
    }
  },
  defaultPaperStyleByParadigm: {
    atomic_blank: "lined",
    stepwise_derivation: "blank",
    visual_diagram: "blank"
  },
  confusableCharacters: [
    { correct: "(", confusables: ["["], note: "开区间圆括号无直角折笔，与闭区间方括号严格区分" },
    { correct: ")", confusables: ["]"], note: "开区间右圆括号无直角折笔，与闭区间右方括号严格区分" },
    { correct: "∞", confusables: ["8"], note: "无穷号横置双环，注意与竖置数字 8 区分" },
    { correct: "≤", confusables: ["<"], note: "核查不等号下方是否存在等号横线" },
    { correct: "≥", confusables: [">"], note: "核查不等号下方是否存在等号横线" },
    { correct: "∪", confusables: ["∩", "U"], note: "并集符号开口向上，交集开口向下" },
    { correct: "○", confusables: ["●"], note: "函数图像端点空心圆表示不含端点，实心点表示含端点" }
  ],
  diagramKeywords: [
    "函数图像", "图像", "作图", "辅助线", "直方图", "频率分布直方图",
    "散点图", "折线图", "茎叶图", "几何图", "画图", "补全图形", "三视图"
  ],
  defaultLiteralPolicy: "semantic_or_math",
  disableChoiceSlashFilterForNonChoice: true,
  rendererPolicy: {
    enableMhchem: false,
    autoDetectInlineFormula: true
  },
  verifierPolicy: {
    strategy: "math_expression",
    defaultChoiceDomainPattern: "^[A-F]{1,6}$",
    supportsIntervalAndSet: true,
    supportsChemistryConservation: false,
    caseSensitiveLiteral: true
  }
};

export default MATH_SUBJECT_PACK;
