import type { PikaSubjectPack } from "../types.js";

export const POLITICS_SUBJECT_PACK: PikaSubjectPack = {
  id: "politics",
  displayName: "思想政治",
  packVersion: "pika_v1",
  supportedParadigms: ["atomic_blank", "point_matching"],
  defaultParadigmByQuestionType: {
    small: "atomic_blank",
    large: "point_matching"
  },
  defaultFinalAnswerPolicy: "process_required",
  defaultScoringAggregation: "any_k_cap",
  coreAxiom:
    "思想政治主观题严守两大刚性铁律：其一，知识模块边界硬隔离，跨模块原理零容忍（一分不给）；其二，“教材核心原理术语 + 结合材料情境分析”双层绑定（缺一扣半或扣原理分）。辨析题须核验正反辩证双侧；涉及宪法法治、国家主权与价值导向争议强制转人工复核。",
  promptAxiomsByParadigm: {
    atomic_blank:
      "思想政治选择题与核心概念填空严守学科规范术语（如法治/法制、权利/权力、人大/政协）与限定模块指向，零先验盲读禁止脑补修正。",
    point_matching:
      "严守知识模块边界硬隔离（如《经济与社会》《政治与法治》《哲学与文化》《法律与生活》《当代国际政治与经济》《逻辑与思维》及哲学二级子模块间越界原理一分不给）与“教材核心术语 + 结合材料析理”双层绑定，支持 any_k_cap 封顶；辨析题须正反双侧辩证回应；价值导向争议强制人工复核。"
  },
  stageAxiomsByParadigm: {
    atomic_blank: {
      stage1Blind:
        "零先验逐字盲读选项或学科概念术语，完整保留学生实际字形，严禁将易混政治术语（如法治/法制、权利/权力）自动洗白。",
      stage2Judge:
        "严格对照标准选项与规范政治术语裁决，关键易混词错写按零容错处理。",
      stage3Arbiter:
        "微距复核涂改与易混偏旁字形（如治/制、利/力），以卷面真实有效笔迹为准。",
      rubricBuild:
        "小题一空一问原子化拆分，明确学科规范术语及允许的等价时政表述。"
    },
    point_matching: {
      stage1Blind:
        "隐藏评分标准与参考要点，分条忠实转录学生卷面作答全文，完整保留教材原理句与材料分析句，严禁替学生补充缺失的原理术语或材料衔接语。",
      stage2Judge:
        "逐点执行四项审计：1）模块边界硬隔离——题干或评分点限定知识模块（含唯物论/辩证法/认识论/唯物史观等子模块）时，跨模块原理一律判 not_satisfied（0 分），禁止同情给分；2）双层绑定——须同时具备“教材核心原理术语”与“结合材料具体分析”，空背原理未联材料最多给一半，只抄材料缺学科术语不给原理分；3）辨析题须核查正反辩证双侧；4）每条 satisfied 须逐字引用 evidenceQuote，遇价值红线争议强制标复核。",
      stage3Arbiter:
        "复核跨模块界定、原理术语与材料结合锚点以及敏感价值导向争议；涉及价值红线的答卷严禁自动终局裁定，必须转交教师人工复核。",
      rubricBuild:
        "为每个采分点显式标注 requiredModuleScope（如《经济与社会》《政治与法治》《唯物辩证法》等）与 dualLayerBinding=true，合理配置 scoringAggregation=\"any_k_cap\" 与 pointCapCount；辨析题须分别拆设正反两侧采分点。"
    }
  },
  defaultPaperStyleByParadigm: {
    atomic_blank: "lined",
    point_matching: "lined"
  },
  confusableCharacters: [
    { correct: "法治", confusables: ["法制"], note: "区分三点水“治”（依法治理）与“制”（法律制度）" },
    { correct: "权利", confusables: ["权力"], note: "区分公民民事/政治“权利”与国家机关公共“权力”" },
    { correct: "辩证", confusables: ["辨证"], note: "区分言字旁“辩”与刀/点“辨”" },
    { correct: "仲裁", confusables: ["仲栽", "仲载"], note: "核查“裁”底部衣字部件" },
    { correct: "侵权", confusables: ["倾权"], note: "区分单人旁“侵”与“倾”" },
    { correct: "制定", confusables: ["制订"], note: "立法语境规范用“制定”" },
    { correct: "人民代表大会", confusables: ["人民政协", "政协"], note: "严禁混淆国家权力机关与爱国统一战线组织" }
  ],
  curriculumModules: [
    {
      id: "economy_and_society",
      label: "经济与社会",
      keywords: [
        "市场决定性作用", "有效市场", "有为政府", "宏观调控", "基本经济制度", "公有制", "非公有制",
        "国有经济", "民营经济", "社会主义市场经济", "市场体系", "市场调节", "财政政策", "货币政策",
        "新发展理念", "创新发展", "协调发展", "绿色发展", "开放发展", "共享发展", "高质量发展",
        "现代化经济体系", "供给侧结构性改革", "实体经济", "按劳分配", "按要素分配", "初次分配",
        "再分配", "第三次分配", "收入分配", "社会保障", "共同富裕", "乡村振兴", "产业链", "营商环境"
      ]
    },
    {
      id: "politics_and_rule_of_law",
      label: "政治与法治",
      keywords: [
        "党的领导", "中国共产党的领导", "以人民为中心", "人民当家作主", "全过程人民民主",
        "人民代表大会制度", "人大代表", "立法权", "监督权", "决定权", "任免权",
        "多党合作", "政治协商", "人民政协", "协商民主", "民主监督", "参政议政",
        "民族区域自治", "基层群众自治", "村委会", "居委会", "依法治国", "法治国家",
        "法治政府", "法治社会", "科学立法", "严格执法", "公正司法", "全民守法", "政务公开", "依法行政"
      ]
    },
    {
      id: "philosophy_and_culture",
      label: "哲学与文化",
      keywords: [
        "物质决定意识", "意识的能动作用", "主观能动性", "客观规律", "一切从实际出发", "实事求是",
        "实践是认识的基础", "实践决定认识", "真理的客观性", "认识的反复性", "无限性",
        "联系的普遍性", "联系的客观性", "联系的多样性", "整体与部分", "系统优化",
        "发展的实质", "量变与质变", "前进性与曲折性", "矛盾的对立统一", "矛盾的普遍性",
        "矛盾的特殊性", "具体问题具体分析", "主要矛盾", "矛盾的主要方面", "两点论与重点论",
        "辩证否定", "社会存在决定社会意识", "生产力与生产关系", "经济基础与上层建筑",
        "人民群众是历史的创造者", "群众观点", "群众路线", "价值观的导向作用", "价值判断与价值选择",
        "中华优秀传统文化", "创造性转化", "创新性发展", "民族精神", "文化自信", "文化交流", "文化交融", "文化强国"
      ]
    },
    {
      id: "law_and_life",
      label: "法律与生活",
      keywords: [
        "民事权利", "民事主体", "人身权", "生命权", "健康权", "姓名权", "肖像权", "名誉权", "隐私权",
        "财产权", "物权", "所有权", "用益物权", "担保物权", "土地承包经营权", "宅基地使用权",
        "知识产权", "著作权", "专利权", "商标权", "合同订立", "要约", "承诺", "有效合同", "违约责任",
        "不可抗力", "侵权责任", "过错侵权", "过错推定", "无过错侵权", "法定继承", "遗嘱继承",
        "夫妻共同财产", "劳动合同", "劳动争议仲裁", "不正当竞争", "虚假宣传", "消费者权益",
        "调解", "仲裁", "民事诉讼", "行政诉讼", "举证责任", "举证责任倒置", "诉讼时效"
      ]
    },
    {
      id: "contemporary_international",
      label: "当代国际政治与经济",
      keywords: [
        "国家主权", "主权国家", "政体", "国体", "议会制", "总统制", "单一制", "联邦制", "利益集团",
        "国际关系", "国家利益", "国际竞争的实质", "世界多极化", "和平与发展", "霸权主义", "强权政治",
        "独立自主的和平外交政策", "人类命运共同体", "多边主义", "全球治理",
        "经济全球化", "跨国公司", "比较优势", "贸易保护主义", "国际组织",
        "联合国", "安理会", "世贸组织", "欧盟", "亚太经合组织", "金砖国家", "上海合作组织", "一带一路"
      ]
    },
    {
      id: "logic_and_thinking",
      label: "逻辑与思维",
      keywords: [
        "同一律", "矛盾律", "排中律", "偷换概念", "自相矛盾", "两不可", "科学思维",
        "概念的外延", "概念的内涵", "下定义", "划分", "性质判断", "关系判断", "联言判断",
        "选言判断", "假言判断", "充分条件", "必要条件", "充要条件", "演绎推理", "三段论",
        "换质位推理", "归纳推理", "不完全归纳", "求同法", "求异法", "共变法", "类比推理",
        "辩证思维", "整体性", "动态性", "分析与综合", "质量互变", "适度原则", "辩证否定观",
        "抽象上升到具体", "创新思维", "联想思维", "迁移", "想象", "发散思维", "聚合思维", "逆向思维", "超前思维"
      ]
    }
  ],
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
};

export default POLITICS_SUBJECT_PACK;
