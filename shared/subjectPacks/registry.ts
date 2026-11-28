import { PHYSICS_SUBJECT_PACK } from "./packs/physics.js";
import {
  DEFAULT_SUBJECT_ID,
  GRADING_PARADIGMS,
  SUBJECT_IDS,
  type GradeLevel,
  type GradingParadigm,
  type PikaSubjectPack,
  type ResolvedRubricProfile,
  type SubjectId
} from "./types.js";

/**
 * Baseline modular Pika subject packs for non-physics subjects.
 * Dedicated subject pack modules (`shared/subjectPacks/packs/<subject>.ts`) override
 * these defaults via `registerSubjectPack(...)` when mounted, ensuring zero merge conflicts
 * and full 9-subject availability in every build configuration.
 */
const BASELINE_SUBJECT_PACKS: Readonly<Record<SubjectId, PikaSubjectPack>> = {
  physics: PHYSICS_SUBJECT_PACK,
  math: {
    packVersion: "pika_v1",
    id: "math",
    displayName: "数学",
    coreAxiom: "数学阅卷严守开闭区间端点 () 与 [] 区分、集合/有序元组结构规范、互斥多解法取高分（best_of_paths）及证明题禁终值短路（process_required）。",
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
    defaultPaperStyleByParadigm: {
      atomic_blank: "lined",
      stepwise_derivation: "blank",
      visual_diagram: "blank"
    },
    diagramKeywords: ["图像", "作图", "函数图", "辅助线", "直方图", "统计图", "散点图", "几何图"],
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
  },
  chemistry: {
    packVersion: "pika_v1",
    id: "chemistry",
    displayName: "化学",
    coreAxiom: "化学阅卷严守元素符号大小写、原子与离子电荷守恒、可逆号与条件规范、高频专有名词错别字一票否决及有机结构四价饱和度。",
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
    defaultPaperStyleByParadigm: {
      atomic_blank: "lined",
      stepwise_derivation: "blank",
      point_matching: "lined",
      visual_diagram: "blank"
    },
    diagramKeywords: ["结构简式", "键线式", "电子式", "装置图", "作图", "流程框图"],
    defaultLiteralPolicy: "case_sensitive_literal",
    disableChoiceSlashFilterForNonChoice: true,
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
    packVersion: "pika_v1",
    id: "biology",
    displayName: "生物",
    coreAxiom: "生物阅卷严守专有名词与大小写基因型零容错、长句机理完整因果链、实验设计对照硬门槛与遗传图解规范要素。",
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
    defaultPaperStyleByParadigm: {
      atomic_blank: "lined",
      point_matching: "lined",
      visual_diagram: "blank"
    },
    diagramKeywords: ["遗传图解", "系谱图", "作图", "曲线图", "柱状图", "示意图"],
    defaultLiteralPolicy: "case_sensitive_literal",
    disableChoiceSlashFilterForNonChoice: true,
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
    packVersion: "pika_v1",
    id: "chinese",
    displayName: "语文",
    coreAxiom: "语文阅卷在名句默写执行字符级绝对零容错（反语言先验洗白），在翻译阅读强调原文证据锚定与采点封顶，在作文执行分档矩阵与硬性格式扣分。",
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
    defaultPaperStyleByParadigm: {
      atomic_blank: "lined",
      point_matching: "lined",
      rubric_band_essay: "grid_800"
    },
    defaultWordCountRules: {
      essay_800: {
        minWords: 800,
        auditMarginWords: 30,
        stepWords: 50,
        deductPerStep: 1,
        floorCapWords: 400,
        floorCapMaxScore: 20,
        unit: "cjk_chars"
      }
    },
    defaultLiteralPolicy: "strict_literal",
    disableChoiceSlashFilterForNonChoice: true,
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
    packVersion: "pika_v1",
    id: "english",
    displayName: "英语",
    coreAxiom: "英语阅卷在拼写与语法填空严防上下文语言脑补（零先验逐字母转录），支持 A-G 七选五与 T/F 判断，作文执行五档矩阵、首句逻辑衔接与词数边界审计。",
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
    defaultPaperStyleByParadigm: {
      atomic_blank: "lined",
      point_matching: "lined",
      rubric_band_essay: "four_line_english"
    },
    defaultWordCountRules: {
      application_15: {
        minWords: 60,
        auditMarginWords: 5,
        stepWords: 20,
        deductPerStep: 2,
        unit: "english_words"
      },
      continuation_25: {
        minWords: 130,
        auditMarginWords: 5,
        stepWords: 20,
        deductPerStep: 2,
        unit: "english_words"
      }
    },
    defaultLiteralPolicy: "case_sensitive_literal",
    disableChoiceSlashFilterForNonChoice: true,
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
    packVersion: "pika_v1",
    id: "history",
    displayName: "历史",
    coreAxiom: "历史阅卷严分材料提炼（反大段机械照抄）与所学史实（时空朝代严校验），小论文按论题明确度、史论结合论证与总结升华分档门禁计分。",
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
    defaultPaperStyleByParadigm: {
      atomic_blank: "lined",
      point_matching: "lined",
      rubric_band_essay: "lined"
    },
    defaultLiteralPolicy: "semantic_or_math",
    disableChoiceSlashFilterForNonChoice: true,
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
    packVersion: "pika_v1",
    id: "politics",
    displayName: "思想政治",
    coreAxiom: "思想政治阅卷严守教材知识模块边界硬隔离（跨模块原理 0 分）、“教材核心术语 + 结合材料分析”双层绑定及价值导向争议强制人工复核。",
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
    defaultPaperStyleByParadigm: {
      atomic_blank: "lined",
      point_matching: "lined"
    },
    defaultLiteralPolicy: "semantic_or_math",
    disableChoiceSlashFilterForNonChoice: true,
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
    packVersion: "pika_v1",
    id: "geography",
    displayName: "地理",
    coreAxiom: "地理阅卷在读图计算核验经纬度方向标识与区时区间，在主观分析强绑定区域图文特征与自然地理因果链，在地理作图核对等值线弯曲与方向箭头。",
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
    defaultPaperStyleByParadigm: {
      atomic_blank: "lined",
      point_matching: "lined",
      visual_diagram: "blank"
    },
    diagramKeywords: ["等值线", "等高线", "等温线", "地形剖面", "剖面图", "洋流", "风向", "晨昏线", "作图"],
    defaultLiteralPolicy: "semantic_or_math",
    disableChoiceSlashFilterForNonChoice: true,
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

const mutableSubjectPackRegistry: Record<SubjectId, PikaSubjectPack> = {
  ...BASELINE_SUBJECT_PACKS
};

/**
 * Live read-only view of all registered Pika subject packs.
 * Dynamically reflects packs mounted via `registerSubjectPack(...)`.
 */
export const SUBJECT_PACKS: Readonly<Record<SubjectId, PikaSubjectPack>> = mutableSubjectPackRegistry;

/**
 * Registers or replaces a modular Pika subject pack at runtime.
 */
export function registerSubjectPack(pack: PikaSubjectPack): void {
  mutableSubjectPackRegistry[pack.id] = pack;
}

/**
 * Batch-registers multiple modular Pika subject packs.
 */
export function registerSubjectPacks(packs: readonly PikaSubjectPack[]): void {
  for (const pack of packs) {
    mutableSubjectPackRegistry[pack.id] = pack;
  }
}

/**
 * Restores registry to built-in baseline packs (for deterministic unit tests).
 */
export function resetSubjectPackRegistryForTests(): void {
  for (const id of SUBJECT_IDS) {
    mutableSubjectPackRegistry[id] = BASELINE_SUBJECT_PACKS[id];
  }
}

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

export function getSubjectPack(subject?: SubjectId): PikaSubjectPack {
  if (subject && isSubjectId(subject)) {
    return mutableSubjectPackRegistry[subject];
  }
  return mutableSubjectPackRegistry[DEFAULT_SUBJECT_ID];
}

export function listSubjectPacks(): readonly PikaSubjectPack[] {
  return SUBJECT_IDS.map((id) => mutableSubjectPackRegistry[id]);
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
