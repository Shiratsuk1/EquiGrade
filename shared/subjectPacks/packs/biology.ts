import type { PikaSubjectPack } from "../types.js";

/**
 * Modular Pika subject pack for Biology (middle / high school NCEE standard).
 * First-principles domain axioms only — zero single-problem patches.
 */
export const BIOLOGY_SUBJECT_PACK: PikaSubjectPack = {
  packVersion: "pika_v1",
  id: "biology",
  displayName: "生物",
  coreAxiom: "生物阅卷严守专业名词错别字一票否决、基因型大小写与性染色体上下标零容错、长句机理因果链无断点审验、实验设计五原则及对照组缺失硬门槛，以及遗传图解全要素规范清单核查。",
  supportedParadigms: ["atomic_blank", "point_matching", "visual_diagram"],
  defaultParadigmByQuestionType: {
    small: "atomic_blank",
    large: "point_matching"
  },
  defaultFinalAnswerPolicy: "process_required",
  defaultScoringAggregation: "any_k_cap",
  promptAxiomsByParadigm: {
    atomic_blank: "生物专业名词、试剂名称与基因型执行零容错且严格区分大小写（如 AaX^B X^b 严禁混淆大小写与上下标）；高频错别字（斐/菲、拟核/拟和、神经递质/神经递汁等）一票否决，严禁语义脑补洗白。",
    point_matching: "生物长句机理阐释严核“刺激/起点→中间信号或代谢环节→靶器官/生理效应→最终结果”无断点因果链与调控方向正误；实验设计按分组编号、等量适宜控制无关变量、单一自变量、对照组设置（硬门槛，缺对照组封顶≤50%）及预期结果-结论一一对应五原则采分，支持 any_k_cap 封顶。",
    visual_diagram: "遗传图解与系谱/分裂图逐项核验亲代/子代符号（P、F1/F2）、杂交/自交符号（×/⊗）与箭头、亲代与子代表现型、基因型、配子及子代比例，漏任一规范要素按项扣分，禁用选择题斜线滤镜。"
  },
  stageAxiomsByParadigm: {
    atomic_blank: {
      stage1Blind: "逐字精确转录专业汉字笔画及基因型字母大小写与性染色体上下标（如 X^B、X^b、I^A、i），严禁据生物常识自动修正错别字或替换大小写。",
      stage2Judge: "优先采信本地高频错别字一票否决与大小写敏感基因型校验器结论；基因型大小写错位、性染色体上标错写或专业术语错一字均判错，严禁语义洗白。",
      stage3Arbiter: "微距放大核对汉字形近偏旁（斐/菲、脲/尿、囊/装、鞘/梢、递质/递汁）及手写字母大小写比例（A/a、B/b、X^B/X^b），客观定案。",
      rubricBuild: "生物概念与基因型填空按一空一问拆分并设 literalMatchPolicy='case_sensitive_literal'，完整列明可接受的等价基因型顺序或规范比例。"
    },
    point_matching: {
      stage1Blind: "隐藏采分要点，逐句忠实转录学生长句机理或实验设计作答，保留调控方向词（促进/抑制、升高/降低、内流/外流）与原字面错别字。",
      stage2Judge: "长句机理须沿因果链逐节点审验并摘录原文 evidenceQuote，只写大方向结论而跳过中间信号通路或调控方向写反的不得判 satisfied；实验设计逐项核查五原则，缺失对照组触发硬门槛封顶。",
      stage3Arbiter: "复核关键调控方向词涂改、专业术语错字以及采分依据是否真实见于卷面（反幻觉审计）。",
      rubricBuild: "长句机理与实验设计锁定 finalAnswerPolicy='process_required'，将中间因果环节与对照组设置拆分为独立 keypoint；开放多原因题设 scoringAggregation='any_k_cap'。"
    },
    visual_diagram: {
      stage1Blind: "在 visualNote 逐项清点遗传图解要素：P/F1/F2 世代标识、× 或 ⊗ 及箭头、亲代表现型、亲代基因型、配子行、子代基因型、子代表现型与子代比例（或细胞分裂图染色体数目与行为特征）。",
      stage2Judge: "对照规范清单逐项审验 diagram_feature 采分点，漏写配子、漏标表现型或漏写 P/F1/× 符号须严格扣分；禁用选择题斜线滤镜。",
      stage3Arbiter: "对照整页与局部图核验基因型上下标涂改、配子连线箭头及比例数字。",
      rubricBuild: "遗传图解设 visual_diagram 与 process_required，将亲代基因型/表现型、配子、子代基因型/表现型及比例与规范符号拆为独立 diagram_feature 评分点。"
    }
  },
  defaultPaperStyleByParadigm: {
    atomic_blank: "lined",
    point_matching: "lined",
    visual_diagram: "blank"
  },
  confusableCharacters: [
    { correct: "斐林试剂", confusables: ["菲林试剂", "非林试剂"], note: "斐为非+文，草字头菲为错字" },
    { correct: "双缩脲试剂", confusables: ["双缩尿试剂", "双缩脉试剂"], note: "脲带月字旁，尿为错字" },
    { correct: "拟核", confusables: ["拟和", "似核"], note: "核为木字旁，和为错字" },
    { correct: "神经递质", confusables: ["神经递汁", "神经弟质"], note: "质字非汁字" },
    { correct: "类囊体", confusables: ["类装体", "类襄体"], note: "囊字完整结构，装/襄为错字" },
    { correct: "磷脂", confusables: ["麟脂", "磷指", "磷酸"], note: "石字旁磷+月字旁脂" },
    { correct: "质壁分离", confusables: ["质闭分离", "脂壁分离"], note: "细胞壁的壁，闭为错字" },
    { correct: "突触", confusables: ["突角", "突独"], note: "触为角+虫" },
    { correct: "反射弧", confusables: ["反射孤", "反射狐"], note: "弓字旁弧，子/犭旁为错字" },
    { correct: "拮抗", confusables: ["结抗", "洁抗"], note: "提手旁拮，纟/氵旁为错字" },
    { correct: "胚芽鞘", confusables: ["胚芽梢", "胚芽悄"], note: "革字旁鞘，木/竖心旁为错字" },
    { correct: "纯合子", confusables: ["纯和子"], note: "合非和" },
    { correct: "联会", confusables: ["连会"], note: "耳字旁联，连为错字" },
    { correct: "琼脂", confusables: ["琼指", "琼酯"], note: "月字旁脂，酉旁酯为错字" },
    { correct: "碳源", confusables: ["炭源"], note: "石字旁碳，炭为错字" },
    { correct: "X^B", confusables: ["X^b", "x^B"], note: "基因型大小写与性染色体上标严格敏感" }
  ],
  diagramKeywords: [
    "遗传图解", "系谱图", "遗传系谱", "细胞分裂图", "曲线图",
    "坐标图", "模式图", "柱形图", "作图", "画图", "绘制"
  ],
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
};

export default BIOLOGY_SUBJECT_PACK;
