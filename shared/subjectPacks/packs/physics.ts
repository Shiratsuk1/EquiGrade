import type { PikaSubjectPack } from "../types.js";

/**
 * Golden reference implementation for Pika modular subject packs.
 * Preserves 100% backward compatibility with legacy physics NextGen grading.
 */
export const PHYSICS_SUBJECT_PACK: PikaSubjectPack = {
  packVersion: "pika_v1",
  id: "physics",
  displayName: "物理",
  coreAxiom: "物理阅卷严守零先验取证、物理量纲与矢量正负方向语义、仪器估读有效数字尾零，并认可所有物理规律自洽的等价建模与推导路径。",
  supportedParadigms: ["atomic_blank", "stepwise_derivation", "visual_diagram"],
  defaultParadigmByQuestionType: {
    small: "atomic_blank",
    large: "stepwise_derivation"
  },
  defaultFinalAnswerPolicy: "full_credit",
  defaultScoringAggregation: "sum_points",
  promptAxiomsByParadigm: {
    atomic_blank: "物理选填与实验读数严格校验有效数字/估读尾零、国际单位量纲与正负方向语义；零先验盲读禁止按参考答案洗白错读。",
    stepwise_derivation: "物理计算大题支持合法等价建模与等效推导；常规计算终值正确可给满分，物理关系式推证题须按 process_required 逐点审验过程。",
    visual_diagram: "实验描点作图、受力分析图、光路图与电路图按坐标轴刻度、斜率截距容差与要素清单逐项采分，禁用选择题斜线滤镜。"
  },
  stageAxiomsByParadigm: {
    atomic_blank: {
      stage1Blind: "客观保留小数末尾估读零、科学计数法指数、根号与物理单位；区分正常连笔与穿透删除线。",
      stage2Judge: "按数学/物理等价、量纲、signPolicy 与有效数字（仪器估读严核尾零）自主定案。",
      stage3Arbiter: "逐字核对小数点、尾零、正负号、根号与单位笔画，禁止按标答洗白。"
    },
    stepwise_derivation: {
      stage1Blind: "按阅读顺序逐行转录有效物理方程、代入式与末行结论（含跨栏补写），划除公式入 struck_out。",
      stage2Judge: "认可等价物理建模与换元；常规计算终值对给满分，关系式推证题按 process_required 逐点审验。",
      stage3Arbiter: "核实跨栏结论、公式上下标与涂改边界，明确对错果断定案。"
    },
    visual_diagram: {
      stage1Blind: "在 visualNote 简述坐标轴刻度、关键描点坐标、拟合直线斜率截距或受力/光路/电路要素。",
      stage2Judge: "按 ±0.5 分度格作图容差与要素清单逐项采分，不以选择题规则误判线条。",
      stage3Arbiter: "对照整页坐标轴与放大图复核关键点位、箭头方向与连线完整度。"
    }
  },
  defaultPaperStyleByParadigm: {
    atomic_blank: "lined",
    stepwise_derivation: "blank",
    visual_diagram: "blank"
  },
  diagramKeywords: ["图像", "作图", "连线", "描点", "光路", "力图", "电路图", "受力分析图"],
  defaultLiteralPolicy: "semantic_or_math",
  disableChoiceSlashFilterForNonChoice: true,
  rendererPolicy: {
    enableMhchem: false,
    autoDetectInlineFormula: true
  },
  verifierPolicy: {
    strategy: "physics_symbolic",
    defaultChoiceDomainPattern: "^[A-F]{1,6}$",
    supportsIntervalAndSet: false,
    supportsChemistryConservation: false,
    caseSensitiveLiteral: true
  }
};

export default PHYSICS_SUBJECT_PACK;
