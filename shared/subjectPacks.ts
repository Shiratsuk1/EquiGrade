export const SUBJECT_IDS = [
  "physics",
  "math",
  "chemistry",
  "biology",
  "chinese",
  "english",
  "history",
  "politics",
  "geography"
] as const;

export type SubjectId = typeof SUBJECT_IDS[number];
export const DEFAULT_SUBJECT_ID: SubjectId = "physics";

export const GRADE_LEVELS = ["middle", "high", "university"] as const;
export type GradeLevel = typeof GRADE_LEVELS[number];

export const GRADING_PARADIGMS = [
  "atomic_blank",
  "stepwise_derivation",
  "point_matching",
  "visual_diagram",
  "rubric_band_essay"
] as const;

export type GradingParadigm = typeof GRADING_PARADIGMS[number];

export const SCORING_AGGREGATIONS = [
  "sum_points",
  "any_k_cap",
  "best_of_paths",
  "band_matrix"
] as const;

export type ScoringAggregation = typeof SCORING_AGGREGATIONS[number];

export type SubjectVerifierStrategy =
  | "physics_symbolic"
  | "math_expression"
  | "chemistry_equation"
  | "strict_literal"
  | "semantic_keypoint";

export interface SubjectRendererPolicy {
  enableMhchem: boolean;
  autoDetectInlineFormula: boolean;
}

export interface SubjectVerifierPolicy {
  strategy: SubjectVerifierStrategy;
  defaultChoiceDomainPattern: string;
  supportsIntervalAndSet: boolean;
  supportsChemistryConservation: boolean;
  caseSensitiveLiteral: boolean;
}

export interface SubjectPack {
  id: SubjectId;
  displayName: string;
  supportedParadigms: readonly GradingParadigm[];
  defaultParadigmByQuestionType: {
    small: GradingParadigm;
    large: GradingParadigm;
  };
  defaultFinalAnswerPolicy: "full_credit" | "process_required";
  defaultScoringAggregation: ScoringAggregation;
  promptAxiomsByParadigm: Partial<Record<GradingParadigm, string>>;
  rendererPolicy: SubjectRendererPolicy;
  verifierPolicy: SubjectVerifierPolicy;
}

export const SUBJECT_PACKS: Readonly<Record<SubjectId, SubjectPack>> = {
  physics: {
    id: "physics",
    displayName: "物理",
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
  },
  math: {
    id: "math",
    displayName: "数学",
    supportedParadigms: ["atomic_blank", "stepwise_derivation", "visual_diagram"],
    defaultParadigmByQuestionType: {
      small: "atomic_blank",
      large: "stepwise_derivation"
    },
    defaultFinalAnswerPolicy: "full_credit",
    defaultScoringAggregation: "best_of_paths",
    promptAxiomsByParadigm: {
      atomic_blank: "数学填空严格区分开闭区间端点 () 与 []、有序坐标元组与无序多解集合；根式、分数与等价不等式允许数学等价转换。",
      stepwise_derivation: "数学解答题支持一题多解（互斥路径按 best_of_paths 取最高分，严禁跨路径混加）；立体几何与代数证明题强制 process_required，抄写题干待证结论绝不短路给满分。",
      visual_diagram: "函数图像、辅助线与统计图表重点校验零点极值、单调凹凸性、端点空实心圆点与坐标轴完整度。"
    },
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
  },
  chemistry: {
    id: "chemistry",
    displayName: "化学",
    supportedParadigms: ["atomic_blank", "stepwise_derivation", "point_matching", "visual_diagram"],
    defaultParadigmByQuestionType: {
      small: "atomic_blank",
      large: "stepwise_derivation"
    },
    defaultFinalAnswerPolicy: "full_credit",
    defaultScoringAggregation: "sum_points",
    promptAxiomsByParadigm: {
      atomic_blank: "化学用语与方程式严守元素大小写、原子数与离子电荷守恒、可逆号与等号区分、条件与聚集状态规范；高频专有名词错别字一票否决。",
      stepwise_derivation: "化学定量计算按守恒法/差量法/三段式多路径择优计分，核验有效数字与摩尔浓度等单位规范。",
      point_matching: "工艺流程与实验原因简答按“操作手段—核心原理—目标效果”因果链踩点，支持任答 K 点封顶（any_k_cap），拒绝脱离体系的空话模板。",
      visual_diagram: "有机结构简式、键线式与装置图重点核查碳骨架长度、官能团连接方向与碳四价饱和度，禁用选择题斜线滤镜。"
    },
    rendererPolicy: {
      enableMhchem: true,
      autoDetectInlineFormula: true
    },
    verifierPolicy: {
      strategy: "chemistry_equation",
      defaultChoiceDomainPattern: "^[A-G]{1,6}$",
      supportsIntervalAndSet: false,
      supportsChemistryConservation: true,
      caseSensitiveLiteral: true
    }
  },
  biology: {
    id: "biology",
    displayName: "生物",
    supportedParadigms: ["atomic_blank", "point_matching", "visual_diagram"],
    defaultParadigmByQuestionType: {
      small: "atomic_blank",
      large: "point_matching"
    },
    defaultFinalAnswerPolicy: "process_required",
    defaultScoringAggregation: "any_k_cap",
    promptAxiomsByParadigm: {
      atomic_blank: "生物专业名词与基因型严格零容错且区分大小写（如 AaX^B X^b），严禁语义脑补洗白错别字。",
      point_matching: "长句机理阐释与实验设计按因果链节点和对照原则采分，支持任答 K 点封顶，缺失关键对照组不得给满。",
      visual_diagram: "遗传图解逐项核验亲代/子代符号、配子、表现型、基因型及子代比例。"
    },
    rendererPolicy: {
      enableMhchem: false,
      autoDetectInlineFormula: false
    },
    verifierPolicy: {
      strategy: "strict_literal",
      defaultChoiceDomainPattern: "^[A-G]{1,6}$",
      supportsIntervalAndSet: false,
      supportsChemistryConservation: false,
      caseSensitiveLiteral: true
    }
  },
  chinese: {
    id: "chinese",
    displayName: "语文",
    supportedParadigms: ["atomic_blank", "point_matching", "rubric_band_essay"],
    defaultParadigmByQuestionType: {
      small: "atomic_blank",
      large: "point_matching"
    },
    defaultFinalAnswerPolicy: "process_required",
    defaultScoringAggregation: "any_k_cap",
    promptAxiomsByParadigm: {
      atomic_blank: "古诗文名句默写与字词书写执行字符级绝对零容错：错字、别字、漏字、添字、颠倒字序该空即计 0 分。",
      point_matching: "现代文阅读、诗词鉴赏与文言翻译按采分要点意对给分，支持 any_k_cap 封顶累加，并须逐字锚定学生卷面原文摘录。",
      rubric_band_essay: "微写作与大作文采用分档矩阵（band_matrix）与全局硬扣分规则（缺题/字数不足/错别字），需结合锚卷标尺与人工复核把关。"
    },
    rendererPolicy: {
      enableMhchem: false,
      autoDetectInlineFormula: false
    },
    verifierPolicy: {
      strategy: "strict_literal",
      defaultChoiceDomainPattern: "^[A-G]{1,6}$",
      supportsIntervalAndSet: false,
      supportsChemistryConservation: false,
      caseSensitiveLiteral: false
    }
  },
  english: {
    id: "english",
    displayName: "英语",
    supportedParadigms: ["atomic_blank", "point_matching", "rubric_band_essay"],
    defaultParadigmByQuestionType: {
      small: "atomic_blank",
      large: "rubric_band_essay"
    },
    defaultFinalAnswerPolicy: "process_required",
    defaultScoringAggregation: "sum_points",
    promptAxiomsByParadigm: {
      atomic_blank: "七选五支持 A-G 选项域，判断题支持 T/F；单词拼写与语法填空严守字母拼写、词形变化与句首大写，零先验盲读防英文语境脑补。",
      point_matching: "微句翻译与阅读简答按固定搭配、语法结构与要点覆盖逐项采分。",
      rubric_band_essay: "应用文与读后续写采用五档制分档矩阵，硬性核查要点覆盖、首句剧情衔接及词数下限。"
    },
    rendererPolicy: {
      enableMhchem: false,
      autoDetectInlineFormula: false
    },
    verifierPolicy: {
      strategy: "strict_literal",
      defaultChoiceDomainPattern: "^[A-G]{1,7}$",
      supportsIntervalAndSet: false,
      supportsChemistryConservation: false,
      caseSensitiveLiteral: true
    }
  },
  history: {
    id: "history",
    displayName: "历史",
    supportedParadigms: ["atomic_blank", "point_matching", "rubric_band_essay"],
    defaultParadigmByQuestionType: {
      small: "atomic_blank",
      large: "point_matching"
    },
    defaultFinalAnswerPolicy: "process_required",
    defaultScoringAggregation: "any_k_cap",
    promptAxiomsByParadigm: {
      point_matching: "材料解析严格区分“根据材料概括（反大段机械照抄）”与“结合所学知识（时空朝代与史实准确）”，支持任答 K 点封顶计分。",
      rubric_band_essay: "开放性历史小论文按论题明确度、多维史论结合论证与总结升华分档赋分，无明确论题或纯史实罗列触发降档封顶。"
    },
    rendererPolicy: {
      enableMhchem: false,
      autoDetectInlineFormula: false
    },
    verifierPolicy: {
      strategy: "semantic_keypoint",
      defaultChoiceDomainPattern: "^[A-F]{1,6}$",
      supportsIntervalAndSet: false,
      supportsChemistryConservation: false,
      caseSensitiveLiteral: false
    }
  },
  politics: {
    id: "politics",
    displayName: "思想政治",
    supportedParadigms: ["atomic_blank", "point_matching"],
    defaultParadigmByQuestionType: {
      small: "atomic_blank",
      large: "point_matching"
    },
    defaultFinalAnswerPolicy: "process_required",
    defaultScoringAggregation: "any_k_cap",
    promptAxiomsByParadigm: {
      point_matching: "严守知识模块边界硬隔离（跨模块原理一分不给）与“教材核心术语 + 结合材料析理”双层绑定，支持 any_k_cap 封顶；价值导向争议强制人工复核。"
    },
    rendererPolicy: {
      enableMhchem: false,
      autoDetectInlineFormula: false
    },
    verifierPolicy: {
      strategy: "semantic_keypoint",
      defaultChoiceDomainPattern: "^[A-F]{1,6}$",
      supportsIntervalAndSet: false,
      supportsChemistryConservation: false,
      caseSensitiveLiteral: false
    }
  },
  geography: {
    id: "geography",
    displayName: "地理",
    supportedParadigms: ["atomic_blank", "point_matching", "visual_diagram"],
    defaultParadigmByQuestionType: {
      small: "atomic_blank",
      large: "point_matching"
    },
    defaultFinalAnswerPolicy: "process_required",
    defaultScoringAggregation: "any_k_cap",
    promptAxiomsByParadigm: {
      atomic_blank: "读图计算填空核验经纬度方向标识（E/W/N/S）、区时格式与相对高差区间。",
      point_matching: "自然成因关注完整地理因果链，人文区位须结合题图区域具体特征落地，支持任答 K 点封顶。",
      visual_diagram: "等值线补绘、地形剖面与风向洋流图对照底图检验弯曲方向、起止高程与箭头朝向。"
    },
    rendererPolicy: {
      enableMhchem: false,
      autoDetectInlineFormula: false
    },
    verifierPolicy: {
      strategy: "semantic_keypoint",
      defaultChoiceDomainPattern: "^[A-F]{1,6}$",
      supportsIntervalAndSet: true,
      supportsChemistryConservation: false,
      caseSensitiveLiteral: false
    }
  }
};

export function isSubjectId(value: unknown): value is SubjectId {
  return typeof value === "string" && (SUBJECT_IDS as readonly string[]).includes(value);
}

export function normalizeGradingParadigm(value: unknown): GradingParadigm | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if ((GRADING_PARADIGMS as readonly string[]).includes(trimmed)) {
    return trimmed as GradingParadigm;
  }
  // Backward-compatible aliases from proposal drafts
  if (trimmed === "rubric_keypoint") return "point_matching";
  if (trimmed === "holistic_banded") return "rubric_band_essay";
  return undefined;
}

export function getSubjectPack(subject?: SubjectId): SubjectPack {
  if (subject && isSubjectId(subject)) {
    return SUBJECT_PACKS[subject];
  }
  return SUBJECT_PACKS[DEFAULT_SUBJECT_ID];
}

export function listSubjectPacks(): readonly SubjectPack[] {
  return SUBJECT_IDS.map((id) => SUBJECT_PACKS[id]);
}

export interface ResolvedRubricProfile {
  subject: SubjectId;
  gradeLevel: GradeLevel;
  gradingParadigm: GradingParadigm;
  subjectPack: SubjectPack;
  isExplicitMultiSubject: boolean;
}

export function resolveRubricProfile(rubric: {
  questionType: "large" | "small";
  subject?: SubjectId;
  gradeLevel?: GradeLevel;
  gradingParadigm?: GradingParadigm;
}): ResolvedRubricProfile {
  const subject: SubjectId = isSubjectId(rubric.subject) ? rubric.subject : DEFAULT_SUBJECT_ID;
  const subjectPack = getSubjectPack(subject);
  const gradeLevel: GradeLevel = rubric.gradeLevel ?? "high";
  const gradingParadigm: GradingParadigm =
    normalizeGradingParadigm(rubric.gradingParadigm)
    ?? subjectPack.defaultParadigmByQuestionType[rubric.questionType];
  const isExplicitMultiSubject =
    rubric.subject !== undefined
    || rubric.gradingParadigm !== undefined
    || rubric.gradeLevel !== undefined;

  return {
    subject,
    gradeLevel,
    gradingParadigm,
    subjectPack,
    isExplicitMultiSubject
  };
}
