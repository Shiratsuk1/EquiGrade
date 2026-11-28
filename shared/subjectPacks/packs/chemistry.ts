import type { PikaSubjectPack } from "../types.js";

/**
 * Modular Pika subject pack for Chemistry (middle / high school NCEE standard).
 * First-principles domain axioms only — zero single-problem patches.
 */
export const CHEMISTRY_SUBJECT_PACK: PikaSubjectPack = {
  packVersion: "pika_v1",
  id: "chemistry",
  displayName: "化学",
  coreAxiom: "化学阅卷严守化学用语零容错（元素大小写、原子与电荷守恒、可逆号与反应条件、热化学聚集状态及 ΔH 等比例缩放）、专有名词高频错别字一票否决、有机结构碳四价与官能团连接朝向规范，以及工艺流程“操作—原理—目标”因果链落地采分。",
  supportedParadigms: ["atomic_blank", "stepwise_derivation", "point_matching", "visual_diagram"],
  defaultParadigmByQuestionType: {
    small: "atomic_blank",
    large: "stepwise_derivation"
  },
  defaultFinalAnswerPolicy: "full_credit",
  defaultScoringAggregation: "sum_points",
  promptAxiomsByParadigm: {
    atomic_blank: "化学用语与方程式严守元素大小写（Co≠CO）、原子数与离子电荷守恒、最简整数比、可逆号 ⇌ 与等号 = 区分、反应条件与气体沉淀符号 ↑/↓、热化学聚集状态与 ΔH 正负号及等比例关系；高频专有名词错别字与定量仪器缺规格一票否决。",
    stepwise_derivation: "化学定量计算（滴定、热重、平衡常数 Kp/Kc、转化率）按守恒法/差量法/三段式多路径 best_of_paths 择优计分，核验列式、有效数字与摩尔浓度等化学单位规范。",
    point_matching: "工艺流程与实验原因简答按“操作手段—平衡/速率/沉淀转化核心原理—目标效果”因果链采分，支持 any_k_cap 任答 K 点封顶，拒绝脱离题干具体离子与物质体系的万能空话模板。",
    visual_diagram: "有机结构简式、键线式、电子式与实验装置图重点核查碳骨架拐点计数、苯环圆圈/共轭双键、官能团连接原子朝向（-CHO≠-COH、-NO2≠-O-NO、酯基方向）与碳四价饱和度，禁用选择题斜线滤镜。"
  },
  stageAxiomsByParadigm: {
    atomic_blank: {
      stage1Blind: "逐字客观转录卷面原始元素大小写、角标、配平系数、电荷上标、箭号（=/⇌/→）、条件、↑/↓、状态 (s)/(l)/(g)/(aq)、ΔH 符号与汉字偏旁部首，绝对严禁自动配平或脑补纠错字。",
      stage2Judge: "优先采信本地原子/电荷守恒、热化学 ΔH 比例与错别字词库硬检验结论；未配平、电荷不守恒、漏可逆号/条件/状态、大小写错或命中高频错字均判错，严禁语义洗白。",
      stage3Arbiter: "微距放大核对元素大小写（Co/CO、Cl/C1）、离子价态上标（Fe2+/Fe3+）、= 与 ⇌ 笔迹以及汉字偏旁结构（酉/月、钅/金、艹/竹、氵/两点水），客观定案。",
      rubricBuild: "化学用语与方程式按一空一问拆分；若涉及仪器规格（如 250 mL 容量瓶）或可逆/热化学条件，在 finalAnswers 中完整保留规范写法并设 literalMatchPolicy='case_sensitive_literal'。"
    },
    stepwise_derivation: {
      stage1Blind: "逐行忠实转录守恒关系式、三段式起始/变化/平衡量、代入算式与带单位终值，划除行入 struck_out。",
      stage2Judge: "认可守恒法、差量法、关系式法与三段式等合法等价路径（按 best_of_paths 取高）；严核有效数字、百分数转化率与化学单位（mol·L⁻¹、g·mol⁻¹、kJ·mol⁻¹）。",
      stage3Arbiter: "核实三段式中间数值涂改、有效数字尾零、化学计量换算因子与终值单位。",
      rubricBuild: "定量计算大题将平行解法编入 alternativePaths，明确精度与单位契约。"
    },
    point_matching: {
      stage1Blind: "隐藏采分要点，忠实分段转录学生工艺流程/实验简答原文及穿插的化学式，保留原话字面错别字。",
      stage2Judge: "逐点对照“操作—原理—目标”因果链并逐字摘录卷面 evidenceQuote；仅写泛化模板套话未落入题干具体离子/杂质体系的不得满分；命中高频错别字按规扣分。",
      stage3Arbiter: "对照原卷核查疑似关键术语错别字、跨行涂改及采分句是否真实存在（反幻觉审计）。",
      rubricBuild: "简答题设 finalAnswerPolicy='process_required'，按“操作/原理/效果”拆分 keypoint，多措施题配置 scoringAggregation='any_k_cap' 与 pointCapCount。"
    },
    visual_diagram: {
      stage1Blind: "在 visualNote 结构化清点：主链与支链碳数、苯环内部圆圈/共轭双键、双键/三键位置、各官能团连接原子朝向、每碳成键总数（四价自检）或实验装置连接顺序与气密要素。",
      stage2Judge: "逐项核对 diagram_feature 要素；碳超四价、官能团连接反转（-COH、HO-/OH- 反向、酯基反转）或苯环漏画圆圈均判不满足；禁用选择题斜线滤镜。",
      stage3Arbiter: "高倍微距清点键线式拐点数、双键平行线、苯环内圈及支链位置涂改痕迹。",
      rubricBuild: "有机结构与装置图设 visual_diagram 与 process_required，将骨架碳数、不饱和键、官能团种类与连接位置拆为独立 diagram_feature 采分点。"
    }
  },
  defaultPaperStyleByParadigm: {
    atomic_blank: "lined",
    stepwise_derivation: "blank",
    point_matching: "lined",
    visual_diagram: "blank"
  },
  confusableCharacters: [
    { correct: "酯", confusables: ["脂"], note: "核查左侧为酉字旁（酯化/乙酸乙酯），月字旁为错字" },
    { correct: "铵", confusables: ["氨"], note: "铵盐/铵根为钅字旁，氨气/氨水为气字头，严禁混用" },
    { correct: "苯", confusables: ["笨"], note: "苯为草字头艹，竹字头为错字" },
    { correct: "酚酞", confusables: ["份酞", "酚肽", "粉酞"], note: "双酉字旁，月/亻/米旁均为错字" },
    { correct: "溴", confusables: ["臭"], note: "溴水/液溴带三点水氵" },
    { correct: "醛", confusables: ["全"], note: "醛基/乙醛带酉字旁" },
    { correct: "羧", confusables: ["酸", "梭"], note: "羧基为羊字旁+夋" },
    { correct: "羟", confusables: ["轻", "经"], note: "羟基为羊字旁+巠" },
    { correct: "坩埚", confusables: ["甘锅", "坩锅", "甘埚"], note: "双土字旁，钅字旁锅为错字" },
    { correct: "蒸馏", confusables: ["蒸溜"], note: "馏为饣字旁，氵旁溜为错字" },
    { correct: "萃取", confusables: ["萃聚", "卒取"], note: "草字头萃+取" },
    { correct: "CO", confusables: ["Co"], note: "大写 O 为一氧化碳，小写 o 为金属钴" },
    { correct: "⇌", confusables: ["=", "→"], note: "可逆反应/弱电解质电离与水解必须双半箭可逆号" }
  ],
  diagramKeywords: [
    "结构简式", "键线式", "电子式", "结构式", "装置图", "实验装置",
    "仪器装置", "流程图", "能量变化图", "滴定曲线", "作图", "画图"
  ],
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
};

export default CHEMISTRY_SUBJECT_PACK;
