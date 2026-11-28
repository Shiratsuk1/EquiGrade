import type { PikaSubjectPack } from "../types.js";

export const HISTORY_SUBJECT_PACK: PikaSubjectPack = {
  id: "history",
  displayName: "历史",
  packVersion: "pika_v1",
  supportedParadigms: ["atomic_blank", "point_matching", "rubric_band_essay"],
  defaultParadigmByQuestionType: {
    small: "atomic_blank",
    large: "point_matching"
  },
  defaultFinalAnswerPolicy: "process_required",
  defaultScoringAggregation: "any_k_cap",
  coreAxiom:
    "历史阅卷以时空坐标与史实准确为底线：材料解析严格区分“根据材料概括（须提炼抽象，反大段机械照抄）”与“结合所学知识（时空朝代与史实一致，错位零分）”；历史小论文坚守“明确可辩护论题 + 多维史论结合论证 + 总结升华”三段式结构门禁。",
  promptAxiomsByParadigm: {
    atomic_blank:
      "历史选择与专有名词填空严守时空朝代、历史事件、制度名称及高频易错专名书写准确；零先验盲读禁止按参考答案洗白朝代或专有名词错别字。",
    point_matching:
      "材料解析严格区分“根据材料概括（反大段机械照抄，允许同义归纳）”与“结合所学知识（时空朝代、制度与阶段特征准确，时空错乱不得分）”，支持任答 K 点封顶（any_k_cap），每条得分点必须逐字锚定卷面原话。",
    rubric_band_essay:
      "开放性历史小论文实行“论题明确度（0–2）+ 多维史论结合论证（0–8）+ 总结升华（0–2）”混合分档架构；无明确可辩护论题触发硬性封顶，纯史实罗列无分析或空谈观点无史实强制降档，简单重复开头不给升华分。"
  },
  stageAxiomsByParadigm: {
    atomic_blank: {
      stage1Blind:
        "零先验逐字转录选项或历史专名，保留学生实际书写的朝代、年号、人名与制度字形，严禁按历史常识自动纠正形近错字（如戊戌/戊戍、嬴政/赢政、藩镇/蕃镇）。",
      stage2Judge:
        "对照标准选项或专名规则判分；历史专名关键形近错字与时空错位按零容错处理，不因“大致意思相近”宽判。",
      stage3Arbiter:
        "通过微距核查涂改与形近偏旁笔画（如戌/戍、嬴/赢、藩/蕃），以卷面真实有效墨迹裁决。",
      rubricBuild:
        "小题一空一问原子化拆分，明确标注历史专名零容错要求及可接受简称。"
    },
    point_matching: {
      stage1Blind:
        "隐藏参考要点与评分细则，忠实分条转录学生卷面作答全文，完整保留朝代、时间、制度专名与原句结构，严禁替学生提炼概括或修正错位朝代。",
      stage2Judge:
        "逐点核验 sourceRequirement：标为 from_material 的要点严查是否脱离大段机械照抄材料原文而完成概括提炼；标为 from_knowledge 的要点严查时空朝代与史实归属一致性（时空张冠李戴判 not_satisfied）。每条 satisfied 必须给出逐字 evidenceQuote，遵守 any_k_cap 封顶，不因长篇“大水漫灌”宽给分。",
      stage3Arbiter:
        "核对争议采分点对应的卷面原文位置，重点复核 evidenceQuote 是否真实存在于卷面、是否存在机械抄材料或朝代/事件张冠李戴。",
      rubricBuild:
        "材料解析题显式设置 scoringAggregation=\"any_k_cap\" 与 pointCapCount，为各采分点标注 sourceRequirement（from_material / from_knowledge / combined）与 antiVerbatimCopy，并在需要时声明时空模块边界 requiredModuleScope。"
    },
    rubric_band_essay: {
      stage1Blind:
        "跳过逐字拆槽盲读，分区识别并转录历史小论文的论题句、各段史实与阐释要点、结论句，并客观估计有效汉字数。",
      stage2Judge:
        "按三段式结构审核：1）论题须为明确可辩护判断句（宽泛话题词如“论中西方交流”不得满分，无明确论题时论证分强制封顶）；2）论证须具备≥2个独立时空/维度史实并与论题形成因果阐释（纯史实罗列无分析或纯空谈无史实不得超过及格档）；3）结论须首尾呼应并升华历史规律/时代意义（机械复读开头不给升华分）；4）一等档内部须依论证深度、史实精度与逻辑凝练度拉开区分，避免优秀答卷无差别直接顶格满分。",
      stage3Arbiter:
        "复核论题是否成立、史实是否存在时空错误及所选档位与子维得分之和是否落在同一区间，边缘档位交由教师确认。",
      rubricBuild:
        "历史小论文采用 band_matrix 与三段式结构评分点（论题/史论结合论证/结论升华），配置分档区间与无论题/纯罗列降档门禁。"
    }
  },
  defaultPaperStyleByParadigm: {
    atomic_blank: "lined",
    point_matching: "lined",
    rubric_band_essay: "lined"
  },
  confusableCharacters: [
    { correct: "戊戌", confusables: ["戊戍", "戌戊", "戊戎"], note: "核查“戌”内横与“戍”内点笔画" },
    { correct: "嬴政", confusables: ["赢政"], note: "核查底部“女”与“贝”部件" },
    { correct: "藩镇", confusables: ["蕃镇", "潘镇"], note: "核查草字头与三点水结构" },
    { correct: "徭役", confusables: ["摇役", "遥役"], note: "核查双人旁“彳”与提手旁“扌”" },
    { correct: "辛亥", confusables: ["辛该", "幸亥"], note: "核查“亥”字形" },
    { correct: "羁縻", confusables: ["羁糜", "羁靡"], note: "核查“縻”底部绞丝旁“糸”" },
    { correct: "漕运", confusables: ["槽运", "嘈运"], note: "核查三点水“氵”与木字旁“木”" },
    { correct: "榷场", confusables: ["权场", "确场"], note: "核查“榷”右部“隺”" },
    { correct: "均田制", confusables: ["钧田制", "军田制"], note: "核查提土旁“均”" },
    { correct: "租庸调", confusables: ["租佣调", "租拥调"], note: "核查“庸”字形" },
    { correct: "洋务运动", confusables: ["洋物运动"], note: "核查“务”与“物”" },
    { correct: "闭关锁国", confusables: ["闭关索国"], note: "核查“锁”金字旁" }
  ],
  curriculumModules: [
    {
      id: "ancient_china_pre_qin",
      label: "先秦时期",
      keywords: [
        "先秦", "夏商周", "西周", "东周", "春秋", "战国", "分封制", "宗法制", "礼乐制", "井田制",
        "百家争鸣", "儒家", "法家", "道家", "墨家", "商鞅变法", "铁犁牛耕", "世卿世禄", "甲骨文"
      ]
    },
    {
      id: "ancient_china_qin_han",
      label: "秦汉时期",
      keywords: [
        "秦朝", "秦代", "汉朝", "汉代", "西汉", "东汉", "秦汉", "皇帝制度", "三公九卿", "郡县制", "郡国并行",
        "推恩令", "中外朝", "中朝", "察举制", "刺史", "盐铁官营", "均输平准", "丝绸之路", "张骞", "张骞通西域",
        "造纸术", "罢黜百家", "独尊儒术", "尊崇儒术"
      ]
    },
    {
      id: "ancient_china_wei_jin_sui_tang",
      label: "魏晋南北朝与隋唐时期",
      keywords: [
        "魏晋", "南北朝", "北魏", "隋朝", "隋代", "唐朝", "唐代", "隋唐", "九品中正制", "士族门阀",
        "孝文帝改革", "三省六部", "科举制", "均田制", "租庸调", "两税法", "藩镇割据", "安史之乱",
        "大运河", "贞观之治", "开元盛世", "羁縻府州", "玄奘", "鉴真"
      ]
    },
    {
      id: "ancient_china_song_yuan",
      label: "宋元时期",
      keywords: [
        "宋朝", "宋代", "北宋", "南宋", "唐宋", "元朝", "元代", "宋元", "二府三司", "重文轻武", "通判",
        "转运使", "王安石变法", "程朱理学", "市坊界限", "交子", "榷场", "行省制", "宣政院", "澎湖巡检司",
        "枢密院", "四大发明", "指南针", "活字印刷"
      ]
    },
    {
      id: "ancient_china_ming_qing",
      label: "明清时期",
      keywords: [
        "明朝", "明代", "清朝", "清代", "明清", "废丞相", "内阁", "军机处", "奏折制度", "密折",
        "八股取士", "一条鞭法", "摊丁入亩", "海禁", "闭关自守", "闭关锁国", "十三行", "商帮",
        "资本主义萌芽", "改土归流", "驻藏大臣", "伊犁将军", "郑和下西洋"
      ]
    },
    {
      id: "modern_china_late_qing",
      label: "晚清近代时期",
      keywords: [
        "晚清", "鸦片战争", "南京条约", "太平天国", "天朝田亩制度", "资政新篇", "洋务运动", "中体西用",
        "甲午战争", "马关条约", "戊戌变法", "百日维新", "维新变法", "义和团", "辛丑条约", "清末新政",
        "预备立宪", "辛亥革命", "同盟会", "三民主义", "武昌起义"
      ]
    },
    {
      id: "modern_china_republic",
      label: "民国时期",
      keywords: [
        "民国", "中华民国", "临时约法", "北洋军阀", "新文化运动", "五四运动", "国民大革命", "北伐战争",
        "国共合作", "土地革命", "井冈山", "长征", "遵义会议", "抗日战争", "全民族抗战", "解放战争",
        "民族工业短暂春天", "官僚资本"
      ]
    },
    {
      id: "contemporary_china_prc",
      label: "新中国时期",
      keywords: [
        "新中国", "建国初期", "土地改革", "一五计划", "三大改造", "人民代表大会制度", "和平共处五项原则",
        "万隆会议", "改革开放", "十一届三中全会", "家庭联产承包责任制", "经济特区", "社会主义市场经济体制",
        "一国两制", "加入世贸组织", "中国式现代化"
      ]
    },
    {
      id: "world_ancient_medieval",
      label: "世界古代与中世纪",
      keywords: [
        "古希腊", "雅典民主", "公民大会", "古罗马", "十二铜表法", "罗马法", "万民法", "中世纪",
        "封君封臣", "庄园经济", "农奴制", "拜占庭", "阿拉伯帝国", "自治城市", "基督教会"
      ]
    },
    {
      id: "world_modern_early",
      label: "近代早期世界",
      keywords: [
        "新航路开辟", "地理大发现", "价格革命", "商业革命", "早期殖民扩张", "文艺复兴", "人文主义",
        "宗教改革", "启蒙运动", "理性主义", "光荣革命", "权利法案", "君主立宪", "1787年宪法",
        "三权分立", "法国大革命", "人权宣言", "拿破仑法典", "第一次工业革命", "蒸汽时代", "工厂制"
      ]
    },
    {
      id: "world_modern_late_contemporary",
      label: "近现代与当代世界",
      keywords: [
        "第二次工业革命", "电气时代", "垄断组织", "巴黎公社", "十月革命", "战时共产主义", "新经济政策",
        "斯大林模式", "苏联模式", "经济大危机", "罗斯福新政", "国家垄断资本主义", "布雷顿森林体系",
        "马歇尔计划", "冷战", "两极格局", "不结盟运动", "欧洲一体化", "经济全球化", "多极化"
      ]
    }
  ],
  defaultWordCountRules: {
    history_essay_12: {
      minWords: 180,
      auditMarginWords: 25,
      floorCapWords: 80,
      floorCapMaxScore: 4,
      unit: "cjk_chars"
    }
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
};

export default HISTORY_SUBJECT_PACK;
