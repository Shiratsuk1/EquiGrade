import type { PikaSubjectPack } from "../types.js";

export const GEOGRAPHY_SUBJECT_PACK: PikaSubjectPack = {
  id: "geography",
  displayName: "地理",
  packVersion: "pika_v1",
  supportedParadigms: ["atomic_blank", "point_matching", "visual_diagram"],
  defaultParadigmByQuestionType: {
    small: "atomic_blank",
    large: "point_matching"
  },
  defaultFinalAnswerPolicy: "process_required",
  defaultScoringAggregation: "any_k_cap",
  coreAxiom:
    "地理读图计算严核经纬度方向标识（E/W/N/S 不可缺省）、区时等价格式、相对高差区间开闭与正午太阳高度角范围；自然地理成因须构建完整物理-地理因果链，人文地理区位与措施须紧扣题图区域具体特征严打脱离区域的万能套话；地理作图须对照底图逐项核验图形要素清单。",
  promptAxiomsByParadigm: {
    atomic_blank:
      "读图计算填空强制核验经纬度方向标识（E/W/N/S 或东西经南北纬不可缺省，0°与180°除外）、区时格式等价（如 14:00/14时/下午2时）、相对高差开闭区间与单位、正午太阳高度角数值范围（0°–90°）及地理专名书写准确。",
    point_matching:
      "自然地理过程成因按完整“环境前提—物理地理机制—最终结果”因果链采分（缺核心机制环节扣分）；人文地理区位与措施须兼顾自然与社会经济维度，且必须锚定题图经纬度/等高线/气候/统计图特征落地，严打与区域环境矛盾的万能模板套话，支持 any_k_cap 封顶。",
    visual_diagram:
      "等值线补绘（弯曲方向“凸高为低/凸低为高”、数值与等值距、闭合边界）、地形剖面图（起止高程、山峰/鞍部/陡崖位置与坡度走势）、风向/洋流流向箭头与晨昏线绘制须对照原题底图逐项检验要素清单，严禁启用选择题穿透斜线滤镜。"
  },
  stageAxiomsByParadigm: {
    atomic_blank: {
      stage1Blind:
        "零先验逐字符盲读经纬度数值与 E/W/N/S 方向字母、区时与日期前缀、区间括号与不等号、角度度分符号及地理专名，严禁替学生补全漏写的方向字母或修正地理错别字。",
      stage2Judge:
        "经纬度除 0°/180° 外漏写或反写 E/W/N/S 方向直接判错；区时允许 14:00/14时/下午2时等规范等价表达但须校验日期偏移一致；相对高差严核区间端点与单位；地理高频专名错别字不宽容。",
      stage3Arbiter:
        "通过微距重点复核 E/W/N/S 字母、度分符号、开闭区间括号及形近地理专名偏旁笔画。",
      rubricBuild:
        "读图计算小题一空一问原子化拆分，区间类填空标明 mathAnswerKind=\"interval\" 及开闭端点要求，经纬度标明完整方向标识。"
    },
    point_matching: {
      stage1Blind:
        "隐藏评分要点，忠实分条转录学生自然过程阐述或人文区位分析全文，完整保留方位、地形、气候、水文及因果连接表达，不替学生补齐因果链断点。",
      stage2Judge:
        "自然地理成因须核验完整因果链条（前提→机制→结果），仅抛结论词缺过程机制不得满分；人文地理区位须核验是否锚定题图区域特征，纯背万能区位套话且脱离或违背题图区域环境者不给满或扣分；每条 satisfied 须附逐字 evidenceQuote，遵守 any_k_cap。",
      stage3Arbiter:
        "复核卷面原话与题图区域特征是否自洽、因果链关键过渡环节是否存在以及 evidenceQuote 是否真实落地。",
      rubricBuild:
        "自然成因题按因果环节拆点并注明关键机制词；人文区位/措施题按自然与社会经济多维设点并配置 scoringAggregation=\"any_k_cap\" 与 pointCapCount，标注必须结合的区域图文依据。"
    },
    visual_diagram: {
      stage1Blind:
        "以 diagram 模态对照原题底图清点学生手绘要素：等值线弯曲方向与标注值、剖面起止高程与极值/陡崖拐点、风向/洋流箭头方向与虚实线型、晨昏线交点与极昼夜范围，禁用选择题斜线滤镜。",
      stage2Judge:
        "按 diagram_feature 要素清单逐项采分：弯曲方向反转、箭头偏向错误（地转偏向力左右搞反）、起止点或关键高程区间越界均逐项扣分。",
      stage3Arbiter:
        "对照原题底图与高分辨率局部图核验涂改线条、箭头朝向、等值线弯曲极值与坐标轴刻度。",
      rubricBuild:
        "地理作图题强制设为 visual_diagram 与 process_required，将等值线弯曲/数值、剖面起止高程/走势、风向洋流箭头方向拆解为独立 diagram_feature 评分点。"
    }
  },
  defaultPaperStyleByParadigm: {
    atomic_blank: "lined",
    point_matching: "lined",
    visual_diagram: "blank"
  },
  diagramKeywords: [
    "等高线",
    "等压线",
    "等温线",
    "等降水量线",
    "等值线",
    "地形剖面",
    "剖面图",
    "风向",
    "洋流",
    "晨昏线",
    "锋面",
    "气旋",
    "反气旋",
    "热力环流",
    "水循环示意",
    "气压带",
    "风带",
    "补绘",
    "画出",
    "绘制",
    "箭头"
  ],
  confusableCharacters: [
    { correct: "冲积扇", confusables: ["冲击扇", "冲积山"], note: "区分积累的“积”与撞击的“击”" },
    { correct: "三角洲", confusables: ["三角州"], note: "水边陆地须带三点水“洲”" },
    { correct: "沙洲", confusables: ["沙州"], note: "水体沉积地貌须用三点水“洲”" },
    { correct: "鞍部", confusables: ["安部", "按部"], note: "核查革字旁“鞍”" },
    { correct: "陡崖", confusables: ["陡涯", "陡岸"], note: "核查山字头“崖”与三点水“涯”" },
    { correct: "褶皱", confusables: ["折皱", "褶州"], note: "核查衣字旁“褶”" },
    { correct: "断层", confusables: ["段层"], note: "区分断裂的“断”与段落的“段”" },
    { correct: "侵蚀", confusables: ["侵食", "倾蚀"], note: "核查“蚀”字形" },
    { correct: "喀斯特", confusables: ["卡斯特", "咯斯特"], note: "核查口字旁“喀”" },
    { correct: "背斜", confusables: ["北斜"], note: "区分“背”与“北”" },
    { correct: "向斜", confusables: ["相斜", "象斜"], note: "区分“向”与“相”" },
    { correct: "锋面", confusables: ["峰面", "风面"], note: "冷暖气团交界面用金字旁“锋”" },
    { correct: "气旋", confusables: ["气漩", "气悬"], note: "大气涡旋用“旋”" },
    { correct: "寒流", confusables: ["汗流", "涵流"], note: "低温洋流用“寒”" },
    { correct: "荒漠化", confusables: ["荒莫化", "慌漠化"], note: "核查三点水“漠”" },
    { correct: "盐渍化", confusables: ["盐滞化", "盐质化"], note: "核查“渍”字形" },
    { correct: "沼泽", confusables: ["招泽", "照泽"], note: "核查三点水“沼”" }
  ],
  curriculumModules: [
    {
      id: "physical_geography",
      label: "自然地理",
      keywords: [
        "大气环流", "热力环流", "气压带", "风带", "季风", "锋面", "气旋", "反气旋", "地形雨",
        "水循环", "地表径流", "下渗", "蒸发", "洋流", "寒流", "暖流", "上升补偿流",
        "内力作用", "外力作用", "流水侵蚀", "流水堆积", "风力侵蚀", "风力堆积", "冰川作用",
        "地壳抬升", "断层", "褶皱", "背斜", "向斜", "喀斯特", "垂直地带性", "非地带性", "自然带"
      ]
    },
    {
      id: "human_geography",
      label: "人文地理",
      keywords: [
        "农业区位", "工业区位", "服务业区位", "交通区位", "城市区位", "城镇化", "逆城市化",
        "产业集聚", "产业转移", "产业链", "市场", "交通", "劳动力", "政策", "科技", "地价",
        "原料", "水源", "土地", "人口迁移", "环境承载力", "地域文化", "可持续发展"
      ]
    },
    {
      id: "regional_and_environment",
      label: "区域地理与资源环境",
      keywords: [
        "区域特征", "水土流失", "荒漠化", "盐渍化", "石漠化", "湿地保护", "生物多样性",
        "资源跨区域调配", "流域综合开发", "生态脆弱区", "碳达峰", "碳中和", "新能源", "能源安全", "粮食安全"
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
    supportsIntervalAndSet: true,
    supportsChemistryConservation: false,
    caseSensitiveLiteral: false
  }
};

export default GEOGRAPHY_SUBJECT_PACK;
