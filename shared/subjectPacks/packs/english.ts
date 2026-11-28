import type { PikaConfusableCharacterEntry, PikaSubjectPack } from "../types.js";
import type { BandDefinition } from "../../types.js";

/**
 * National New Gaokao 15-point practical writing (应用文写作) five-band matrix.
 */
export const ENGLISH_APPLICATION_FIVE_BAND_MATRIX: readonly BandDefinition[] = [
  {
    bandId: "band_5",
    label: "第五档",
    minScore: 13,
    maxScore: 15,
    criteriaSummary: "完全完成试题规定的任务，覆盖所有内容要点，应用较多语法结构和高级词汇，基本无语法错误，行文自然连贯，交际得体。"
  },
  {
    bandId: "band_4",
    label: "第四档",
    minScore: 10,
    maxScore: 12,
    criteriaSummary: "完全完成了试题规定的任务，覆盖主要内容，语法结构与词汇能满足任务要求，仅有少量错误，段落衔接较紧凑。"
  },
  {
    bandId: "band_3",
    label: "第三档",
    minScore: 7,
    maxScore: 9,
    criteriaSummary: "基本完成了试题规定的任务，漏掉部分次要点，语法与词汇较单调，存在一定错误但不影响基本理解。"
  },
  {
    bandId: "band_2",
    label: "第二档",
    minScore: 4,
    maxScore: 6,
    criteriaSummary: "未恰当完成试题规定的任务，漏掉或未描述清楚主要内容，语法结构单调，语言错误较多并影响理解。"
  },
  {
    bandId: "band_1",
    label: "第一档",
    minScore: 1,
    maxScore: 3,
    criteriaSummary: "未完成试题规定的任务，明显遗漏主要内容，词汇有限、句式破碎，难以传达有效信息。"
  },
  {
    bandId: "band_0",
    label: "零分档",
    minScore: 0,
    maxScore: 0,
    criteriaSummary: "白卷、抄袭或所写内容完全与题目无关、无法看清。"
  }
];

/**
 * National New Gaokao 25-point reading-to-write continuation (读后续写) five-band matrix.
 */
export const ENGLISH_CONTINUATION_FIVE_BAND_MATRIX: readonly BandDefinition[] = [
  {
    bandId: "band_5",
    label: "第五档",
    minScore: 21,
    maxScore: 25,
    criteriaSummary: "与所给短文融洽度高，与所提供各段落开头语衔接合理，情节逻辑推进自然丰富，语言风格协同且准确生动。"
  },
  {
    bandId: "band_4",
    label: "第四档",
    minScore: 16,
    maxScore: 20,
    criteriaSummary: "与所给短文融洽度较高，与段落开头语衔接较合理，情节较完整，语法词汇较丰富准确，偶有小错。"
  },
  {
    bandId: "band_3",
    label: "第三档",
    minScore: 11,
    maxScore: 15,
    criteriaSummary: "与所给短文关系较为密切，与段落开头语有一定程度衔接，情节基本合理，语言错误偏多但尚可理解。"
  },
  {
    bandId: "band_2",
    label: "第二档",
    minScore: 6,
    maxScore: 10,
    criteriaSummary: "与所给短文有一定关系，但与段落开头语衔接生硬或偏离主线，内容单薄或语言错误较多严重影响理解。"
  },
  {
    bandId: "band_1",
    label: "第一档",
    minScore: 1,
    maxScore: 5,
    criteriaSummary: "产出内容太少、严重抄袭原文或脱离续写主线，语言支离破碎无法表达连贯情节。"
  },
  {
    bandId: "band_0",
    label: "零分档",
    minScore: 0,
    maxScore: 0,
    criteriaSummary: "白卷、完全照抄原文或内容完全无关。"
  }
];

/**
 * Curated general UK/US controlled spelling equivalence groups (first-principles orthography).
 * Never conflates distinct lexical meanings or grammar inflections.
 */
export const ENGLISH_UK_US_EQUIVALENT_GROUPS: readonly (readonly string[])[] = [
  // -or / -our
  ["color", "colour"],
  ["colors", "colours"],
  ["colored", "coloured"],
  ["coloring", "colouring"],
  ["colorful", "colourful"],
  ["favorite", "favourite"],
  ["favorites", "favourites"],
  ["favor", "favour"],
  ["favors", "favours"],
  ["favored", "favoured"],
  ["favorable", "favourable"],
  ["honor", "honour"],
  ["honors", "honours"],
  ["honored", "honoured"],
  ["honoring", "honouring"],
  ["honorable", "honourable"],
  ["humor", "humour"],
  ["humorous", "humourous"],
  ["labor", "labour"],
  ["labors", "labours"],
  ["labored", "laboured"],
  ["laboring", "labouring"],
  ["neighbor", "neighbour"],
  ["neighbors", "neighbours"],
  ["neighboring", "neighbouring"],
  ["neighborhood", "neighbourhood"],
  ["neighborhoods", "neighbourhoods"],
  ["flavor", "flavour"],
  ["flavors", "flavours"],
  ["flavored", "flavoured"],
  ["behavior", "behaviour"],
  ["behaviors", "behaviours"],
  ["behavioral", "behavioural"],
  ["harbor", "harbour"],
  ["harbors", "harbours"],
  ["odor", "odour"],
  ["odors", "odours"],
  ["rumor", "rumour"],
  ["rumors", "rumours"],
  ["vigor", "vigour"],
  ["splendor", "splendour"],
  ["endeavor", "endeavour"],
  ["endeavors", "endeavours"],
  ["savior", "saviour"],
  // -er / -re
  ["center", "centre"],
  ["centers", "centres"],
  ["centered", "centred"],
  ["centering", "centring"],
  ["theater", "theatre"],
  ["theaters", "theatres"],
  ["meter", "metre"],
  ["meters", "metres"],
  ["kilometer", "kilometre"],
  ["kilometers", "kilometres"],
  ["centimeter", "centimetre"],
  ["centimeters", "centimetres"],
  ["millimeter", "millimetre"],
  ["millimeters", "millimetres"],
  ["liter", "litre"],
  ["liters", "litres"],
  ["fiber", "fibre"],
  ["fibers", "fibres"],
  ["somber", "sombre"],
  ["meager", "meagre"],
  // -ize / -ise and -yze / -yse
  ["analyze", "analyse"],
  ["analyzes", "analyses"],
  ["analyzed", "analysed"],
  ["analyzing", "analysing"],
  ["organize", "organise"],
  ["organizes", "organises"],
  ["organized", "organised"],
  ["organizing", "organising"],
  ["organization", "organisation"],
  ["organizations", "organisations"],
  ["realize", "realise"],
  ["realizes", "realises"],
  ["realized", "realised"],
  ["realizing", "realising"],
  ["realization", "realisation"],
  ["recognize", "recognise"],
  ["recognizes", "recognises"],
  ["recognized", "recognised"],
  ["recognizing", "recognising"],
  ["apologize", "apologise"],
  ["apologizes", "apologises"],
  ["apologized", "apologised"],
  ["apologizing", "apologising"],
  ["criticize", "criticise"],
  ["criticizes", "criticises"],
  ["criticized", "criticised"],
  ["criticizing", "criticising"],
  ["emphasize", "emphasise"],
  ["emphasizes", "emphasises"],
  ["emphasized", "emphasised"],
  ["emphasizing", "emphasising"],
  ["memorize", "memorise"],
  ["memorizes", "memorises"],
  ["memorized", "memorised"],
  ["memorizing", "memorising"],
  ["summarize", "summarise"],
  ["summarizes", "summarises"],
  ["summarized", "summarised"],
  ["summarizing", "summarising"],
  ["symbolize", "symbolise"],
  ["symbolizes", "symbolises"],
  ["symbolized", "symbolised"],
  ["specialize", "specialise"],
  ["specializes", "specialises"],
  ["specialized", "specialised"],
  ["globalize", "globalise"],
  ["globalization", "globalisation"],
  ["modernize", "modernise"],
  ["modernization", "modernisation"],
  ["civilization", "civilisation"],
  ["prioritize", "prioritise"],
  ["characterize", "characterise"],
  ["maximize", "maximise"],
  ["minimize", "minimise"],
  ["utilize", "utilise"],
  // Single vs double L
  ["traveling", "travelling"],
  ["traveled", "travelled"],
  ["traveler", "traveller"],
  ["travelers", "travellers"],
  ["canceling", "cancelling"],
  ["canceled", "cancelled"],
  ["modeling", "modelling"],
  ["modeled", "modelled"],
  ["labeling", "labelling"],
  ["labeled", "labelled"],
  ["leveling", "levelling"],
  ["leveled", "levelled"],
  ["quarreling", "quarrelling"],
  ["quarreled", "quarrelled"],
  ["signaling", "signalling"],
  ["signaled", "signalled"],
  ["marvelous", "marvellous"],
  ["jewelry", "jewellery"],
  ["woolen", "woollen"],
  ["fulfill", "fulfil"],
  ["fulfills", "fulfils"],
  ["fulfillment", "fulfilment"],
  ["skillful", "skilful"],
  ["enroll", "enrol"],
  ["enrolls", "enrols"],
  ["enrollment", "enrolment"],
  ["installment", "instalment"],
  ["counselor", "counsellor"],
  // -se / -ce and miscellaneous standard UK/US pairs
  ["defense", "defence"],
  ["defenses", "defences"],
  ["offense", "offence"],
  ["offenses", "offences"],
  ["pretense", "pretence"],
  ["program", "programme"],
  ["programs", "programmes"],
  ["dialog", "dialogue"],
  ["dialogs", "dialogues"],
  ["catalog", "catalogue"],
  ["catalogs", "catalogues"],
  ["gray", "grey"],
  ["judgment", "judgement"],
  ["judgments", "judgements"],
  ["acknowledgment", "acknowledgement"],
  ["aging", "ageing"],
  ["airplane", "aeroplane"],
  ["airplanes", "aeroplanes"],
  ["aluminum", "aluminium"],
  ["artifact", "artefact"],
  ["artifacts", "artefacts"],
  ["check", "cheque"],
  ["curb", "kerb"],
  ["tire", "tyre"],
  ["tires", "tyres"],
  ["plow", "plough"],
  ["mold", "mould"],
  ["cozy", "cosy"],
  ["pajamas", "pyjamas"],
  ["mustache", "moustache"],
  ["math", "maths"],
  ["skeptical", "sceptical"],
  ["esthetic", "aesthetic"],
  ["encyclopedia", "encyclopaedia"],
  ["maneuver", "manoeuvre"],
  ["maneuvers", "manoeuvres"],
  ["donut", "doughnut"]
];

/**
 * First-principles cursive English letter/digraph confusion entries for micro-crop verification.
 */
export const ENGLISH_CURSIVE_CONFUSABLE_PAIRS: readonly PikaConfusableCharacterEntry[] = [
  { correct: "u", confusables: ["n"], note: "底部弧线开口向上(u) vs 顶部拱起开口向下(n)" },
  { correct: "n", confusables: ["u"], note: "顶部拱起开口向下(n) vs 底部弧线(u)" },
  { correct: "a", confusables: ["o"], note: "右侧垂直回锋短尾(a) vs 闭合椭圆无右竖尾(o)" },
  { correct: "o", confusables: ["a"], note: "闭合椭圆(o) vs 带右下竖尾(a)" },
  { correct: "r", confusables: ["v"], note: "左竖起笔右肩钩(r) vs 尖底双斜边(v)" },
  { correct: "v", confusables: ["r"], note: "尖底双斜边(v) vs 左竖右肩(r)" },
  { correct: "e", confusables: ["c"], note: "中部横杠闭合小圈(e) vs 开放弧线无中横(c)" },
  { correct: "c", confusables: ["e"], note: "开放弧线(c) vs 带中横闭合眼(e)" },
  { correct: "d", confusables: ["cl"], note: "连体单字母右竖长柄(d) vs 分离双字母 c+l 间距" },
  { correct: "cl", confusables: ["d"], note: "双字母独立起收笔(cl) vs 单体闭合腹(d)" },
  { correct: "m", confusables: ["rn"], note: "三连拱一体化(m) vs r+n 之间明显断笔间距" },
  { correct: "rn", confusables: ["m"], note: "双字母 r+n 分离起笔 vs 单字母三拱(m)" },
  { correct: "i", confusables: ["l"], note: "顶部圆点与短竖高度(i) vs 高竖无点(l)" }
];

export const ENGLISH_SUBJECT_PACK: PikaSubjectPack = {
  packVersion: "pika_v1",
  id: "english",
  displayName: "英语",
  supportedParadigms: ["atomic_blank", "point_matching", "rubric_band_essay"],
  defaultParadigmByQuestionType: {
    small: "atomic_blank",
    large: "rubric_band_essay"
  },
  defaultFinalAnswerPolicy: "process_required",
  defaultScoringAggregation: "sum_points",
  coreAxiom:
    "英语单词拼写与语法填空坚持绝对上下文隔离的字母级零先验盲读，严守拼写、单复数、时态语态与句首大写（仅承认受控英美拼写变体），严禁利用英文语言先验脑补缺漏字母；应用文与读后续写执行新高考五档制矩阵，硬性核查要点覆盖、首句剧情衔接与词数下限。",
  promptAxiomsByParadigm: {
    atomic_blank:
      "七选五支持 A-G 选项域，判断题支持 T/F；单词拼写与语法填空严守字母拼写、单复数、时态语态、词性变化及句首大写，一字母错误即 0 分，仅承认受控英美拼写等价（如 color/colour）；短文改错须同时核验删除线/插入符(^)/替换符号与目标词二元组；零先验盲读严防按句意脑补缺漏字母。",
    point_matching:
      "微句翻译与阅读简答按核心固定搭配、从句语法结构、时态语态与要点覆盖逐项采分，须逐字摘录学生卷面英文原句作为判分依据，支持 any_k_cap 封顶累加。",
    rubric_band_essay:
      "应用文（15 分）与读后续写（25 分）采用全国新高考五档制分档矩阵，硬性核查要点覆盖、语言丰富准确、首句剧情衔接及词数下限（应用文 ≥60 词、读后续写 ≥130 词）；续写偏离两段首句主线或严重抄袭原文强制降档封顶。"
  },
  stageAxiomsByParadigm: {
    atomic_blank: {
      stage1Blind:
        "脱离英文句意与语法常识，纯按像素笔画逐字母客观转录；重点标出草写连笔易混对（u/n、a/o、r/v、e/c、cl/d、m/rn）与首字母大小写形态；短文改错严禁丢弃 struck_out 旧词，必须保留“旧词->新词”或“^插入词”或“\\删除词”二元组。",
      stage2Judge:
        "严守零容错拼写与大小写规范：缺字母、颠倒字母、单复数/时态错误或句首漏大写一律判 incorrect（0 分）；仅受控英美拼写变体可等价；七选五限定 A-G、判断题限定 T/F；若 Stage 1 盲读出现疑似拼写错误或草写粘连，严禁凭语境洗白，须按清晰笔画裁决或触发微距复审。",
      stage3Arbiter:
        "结合 4x 像素微距与同卷其他空位字母样本（重点比对考生本人的 a/o、u/n、r/v、e/c、cl/d 笔势）裁决真实字母序列与大小写；确认拼写缺漏或词形错误果断判 incorrect，严禁受英文语境诱导洗白。",
      rubricBuild:
        "按一空一问原子拆分；七选五设 choiceDomainPattern=\"^[A-G]{1,7}$\"，判断题设 choiceDomainPattern=\"^(T|F)$\"；单词拼写与语法填空锁 literalMatchPolicy=\"case_sensitive_literal\"。"
    },
    point_matching: {
      stage1Blind:
        "去标答忠实转录学生英文原句，原样保留拼写错误、冠词介词遗漏与时态偏差，严禁自动纠错或润色语法。",
      stage2Judge:
        "按核心固定搭配、从句句型、时态语态与信息要点逐项审验；每条 satisfied 必须逐字引用学生卷面原话（evidenceQuote），禁止脱离原文给分。",
      stage3Arbiter:
        "复核争议英文词形、时态动词后缀及原文摘录真实性，防止要点幻觉或拼写洗白。",
      rubricBuild:
        "将句译与阅读简答拆解为独立 keypoint（搭配/句型/时态/要点），锁定 finalAnswerPolicy=\"process_required\"。"
    },
    rubric_band_essay: {
      stage1Blind:
        "英语写作跳过逐字拆槽盲读，定位整篇作答区、段落衔接结构、估算有效英文词数（排除划除词与孤立标点）并标记代表性高级表达与核心语法错句锚点。",
      stage2Judge:
        "按全国新高考五档制（应用文 15 分：13-15/10-12/7-9/4-6/1-3；读后续写 25 分：21-25/16-20/11-15/6-10/1-5）综合评定要点覆盖、首句剧情衔接、词汇语法与连贯性；最高档须审慎保留满分顶格（常规优秀佳作通常落于档内中位，仅近乎无可挑剔的标杆卷方顶格给满）；续写偏离首句主线须降档封顶但对尚通顺的语言维度客观按实赋分；仅在临界灰区词数（52-68 或 122-138 词）标复核。",
      stage3Arbiter:
        "复核读后续写首句衔接断层、严重抄袭原文判定、临界灰区词数核算及分档与总分越界矛盾；重大分歧交人工终裁。",
      rubricBuild:
        "配置 scoringAggregation=\"band_matrix\"、finalAnswerPolicy=\"process_required\"、paperStyle=\"four_line_english\"、五档 bandDefinitions 与 globalDeductions（应用文 <60 词扣 2 分、读后续写 <130 词扣分及偏离首句封顶）。"
    }
  },
  defaultPaperStyleByParadigm: {
    atomic_blank: "lined",
    point_matching: "lined",
    rubric_band_essay: "four_line_english"
  },
  confusableCharacters: ENGLISH_CURSIVE_CONFUSABLE_PAIRS,
  controlledEquivalents: ENGLISH_UK_US_EQUIVALENT_GROUPS,
  defaultWordCountRules: {
    application_15: {
      minWords: 60,
      auditMarginWords: 8,
      stepWords: 10,
      deductPerStep: 2,
      floorCapWords: 40,
      floorCapMaxScore: 6,
      unit: "english_words"
    },
    continuation_25: {
      minWords: 130,
      auditMarginWords: 8,
      stepWords: 20,
      deductPerStep: 2,
      floorCapWords: 80,
      floorCapMaxScore: 10,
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
};

export default ENGLISH_SUBJECT_PACK;
