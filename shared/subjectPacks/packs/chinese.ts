import type { PikaConfusableCharacterEntry, PikaSubjectPack } from "../types.js";
import type { BandDefinition } from "../../types.js";

/**
 * Standard 60-point Chinese Gaokao essay four-band scoring matrix.
 * Used as a first-principles fallback when a rubric omits explicit band definitions.
 */
export const CHINESE_ESSAY_FOUR_BAND_MATRIX: readonly BandDefinition[] = [
  {
    bandId: "band_1",
    label: "一类文",
    minScore: 51,
    maxScore: 60,
    criteriaSummary: "切合题意，立意深刻，思辨严谨，材料充实典型，结构圆融，语言精练富有文采。"
  },
  {
    bandId: "band_2",
    label: "二类文",
    minScore: 43,
    maxScore: 50,
    criteriaSummary: "符合题意，中心明确，内容较充实，结构完整清晰，语言通顺流畅。"
  },
  {
    bandId: "band_3",
    label: "三类文",
    minScore: 35,
    maxScore: 42,
    criteriaSummary: "基本符合题意，立意偏浅或局部游离，内容单薄，结构基本完整，语言基本通顺。"
  },
  {
    bandId: "band_4",
    label: "四类文",
    minScore: 0,
    maxScore: 34,
    criteriaSummary: "偏离题意或严重套作，中心不明，内容空洞或字数严重不足（<400字），语病较多。"
  }
];

/**
 * Strictly orthographic CJK variant character equivalence groups (异体字受控白名单).
 * Only indisputable glyph variants are included by default; edition-dependent characters
 * (e.g. 唯/惟) are kept separate in `CHINESE_EDITION_VARIANT_GROUPS` and must be opted in.
 */
export const CHINESE_CONTROLLED_VARIANT_GROUPS: readonly (readonly string[])[] = [
  ["峰", "峯"],
  ["群", "羣"],
  ["烟", "煙"],
  ["游", "遊"],
  ["迹", "跡"],
  ["咏", "詠"],
  ["雕", "彫"],
  ["鉴", "鑑"],
  ["暖", "煖"],
  ["窗", "窓"],
  ["略", "畧"],
  ["叹", "歎"],
  ["回", "廻"],
  ["泪", "淚"],
  ["启", "啓"],
  ["叙", "敘"]
];

/**
 * Textbook-edition-sensitive CJK character pairs that must NEVER be accepted globally
 * unless explicitly enabled by rubric configuration or reference alternatives.
 */
export const CHINESE_EDITION_VARIANT_GROUPS: readonly (readonly string[])[] = [
  ["唯", "惟"],
  ["度", "渡"],
  ["象", "像"],
  ["采", "彩"],
  ["坐", "座"],
  ["直", "值"],
  ["反", "返"]
];

/**
 * First-principles high-frequency Chinese orthographic / radical confusable characters.
 * Pure character-level visual confusion knowledge (zero exam-specific answer hardcoding).
 */
export const CHINESE_CONFUSABLE_CHARACTERS: readonly PikaConfusableCharacterEntry[] = [
  { correct: "锲", confusables: ["契"], note: "左金字旁(钅)不可缺省" },
  { correct: "粟", confusables: ["栗"], note: "下为「米」而非「木」" },
  { correct: "仓", confusables: ["苍"], note: "无草字头 vs 草字头" },
  { correct: "苍", confusables: ["仓", "沧"], note: "草字头 vs 无偏旁/三点水" },
  { correct: "沧", confusables: ["苍", "仓"], note: "三点水(氵)不可误作草字头" },
  { correct: "渔", confusables: ["鱼"], note: "三点水(氵)不可漏写" },
  { correct: "蓬", confusables: ["篷"], note: "草字头(艹) vs 竹字头(⺮)" },
  { correct: "篷", confusables: ["蓬"], note: "竹字头(⺮) vs 草字头(艹)" },
  { correct: "燥", confusables: ["躁", "噪"], note: "火字旁 vs 足字旁/口字旁" },
  { correct: "躁", confusables: ["燥", "噪"], note: "足字旁 vs 火字旁/口字旁" },
  { correct: "辩", confusables: ["辨", "辫"], note: "中间为「讠」而非点撇或绞丝" },
  { correct: "辨", confusables: ["辩", "辫"], note: "中间为点撇而非「讠」或绞丝" },
  { correct: "竞", confusables: ["竟"], note: "上「立」下「兄」与「竟」区分" },
  { correct: "竟", confusables: ["竞"], note: "「音」下「儿」不可误作「竞」" },
  { correct: "弛", confusables: ["驰"], note: "弓字旁 vs 马字旁" },
  { correct: "驰", confusables: ["弛"], note: "马字旁 vs 弓字旁" },
  { correct: "暄", confusables: ["喧"], note: "日字旁 vs 口字旁" },
  { correct: "峻", confusables: ["骏", "竣"], note: "山字旁 vs 马字旁/立字旁" },
  { correct: "赢", confusables: ["羸"], note: "下中为「贝」而非「羊」" },
  { correct: "籍", confusables: ["藉"], note: "竹字头(⺮) vs 草字头(艹)" },
  { correct: "销", confusables: ["消"], note: "金字旁(钅) vs 三点水(氵)" },
  { correct: "戴", confusables: ["带"], note: "「戴」结构与「带」不可混用" },
  { correct: "己", confusables: ["已", "巳"], note: "竖弯钩开口(己)/半封(已)/全封(巳)" },
  { correct: "已", confusables: ["己", "巳"], note: "竖弯钩半封口(已)" },
  { correct: "戌", confusables: ["戊", "戍"], note: "中横(戌)/空心(戊)/中点(戍)" },
  { correct: "戍", confusables: ["戊", "戌"], note: "中点(戍)/空心(戊)/中横(戌)" },
  { correct: "侯", confusables: ["候"], note: "「侯」无中间短竖，「候」有短竖" },
  { correct: "候", confusables: ["侯"], note: "「候」中间有短竖不可漏写" },
  { correct: "崇", confusables: ["祟"], note: "上「山」(崇) vs 上「出」(祟)" },
  { correct: "徙", confusables: ["徒"], note: "右上「止」与「走」底区分" },
  { correct: "蓝", confusables: ["篮"], note: "草字头(艹) vs 竹字头(⺮)" },
  { correct: "暮", confusables: ["幕", "慕"], note: "底为「日」(暮) vs 「巾」(幕) vs 「小」(慕)" },
  { correct: "详", confusables: ["祥"], note: "言字旁(讠) vs 示字旁(礻)" },
  { correct: "暇", confusables: ["遐"], note: "日字旁 vs 走之底" },
  { correct: "融", confusables: ["溶"], note: "无三点水 vs 三点水(氵)" },
  { correct: "须", confusables: ["需"], note: "「须」与「需」不可混用" },
  { correct: "粹", confusables: ["萃"], note: "米字旁 vs 草字头" },
  { correct: "陨", confusables: ["殒", "损"], note: "左耳刀(阝) vs 歹字旁/提手旁" },
  { correct: "箫", confusables: ["萧"], note: "竹字头(⺮) vs 草字头(艹)" },
  { correct: "萧", confusables: ["箫"], note: "草字头(艹) vs 竹字头(⺮)" },
  { correct: "渺", confusables: ["缈"], note: "三点水(氵) vs 绞丝旁(纟)" },
  { correct: "寥", confusables: ["潦"], note: "宝盖头(宀) vs 三点水(氵)" },
  { correct: "磐", confusables: ["磬"], note: "下「石」(磐) vs 下「缶」(磬)" },
  { correct: "膺", confusables: ["赝"], note: "内「月」(膺) vs 内「贝」(赝)" }
];

export const CHINESE_SUBJECT_PACK: PikaSubjectPack = {
  packVersion: "pika_v1",
  id: "chinese",
  displayName: "语文",
  supportedParadigms: ["atomic_blank", "point_matching", "rubric_band_essay"],
  defaultParadigmByQuestionType: {
    small: "atomic_blank",
    large: "point_matching"
  },
  defaultFinalAnswerPolicy: "process_required",
  defaultScoringAggregation: "any_k_cap",
  coreAxiom:
    "语文古诗文默写与字词书写执行字符级绝对零容错与零先验笔画盲读，严禁语言模型依上下文脑补洗白错别字；现代文阅读、诗词鉴赏与文言翻译按要点采意、原文逐字锚定及实词通顺度联动计分；大作文采用四档分档矩阵、切题门禁与全局格式硬扣分并辅以锚卷校准及人工把关。",
  promptAxiomsByParadigm: {
    atomic_blank:
      "古诗文名句默写与字词书写执行字符级绝对零容错：错字、别字、漏字、添字、颠倒字序或涂抹无法辨认笔画该空即计 0 分；严格按零先验笔画结构客观转录，仅承认显式声明的受控异体字。",
    point_matching:
      "现代文阅读、古诗词鉴赏、语用简答与文言文翻译按采分要点意对给分，支持任答 K 点封顶（any_k_cap）；每条 satisfied 判定须逐字摘录学生卷面原话（evidenceQuote）锚定，禁止空口给分；文言翻译须同时核验关键实词/虚词/活用/句式与句意通顺度，核心译词 0 命中时通顺度封顶 0 分。",
    rubric_band_essay:
      "微写作与 800 字方格纸大作文采用四档分档矩阵（band_matrix）与全局硬扣分规则（缺题目扣 2 分、不足 800 字每少 50 字扣 1 分且不足 400 字封顶四类、错别字每字扣 1 分最多扣 3 分）；切题立意优先，跑题或压线字数触发锚卷核验与人工复核。"
  },
  stageAxiomsByParadigm: {
    atomic_blank: {
      stage1Blind:
        "逐字按偏旁部首与笔画结构零先验盲读，完全忽略诗句上下句与语义联想；疑似缺笔、多笔或偏旁相近（如钅/无、米/木、艹/⺮、氵/两点水）须忠实抄录并入候选，严禁自动补全为正确汉字。",
      stage2Judge:
        "严守字符级零容错与反洗白铁律：一字错、漏、添、倒序即判 incorrect（0 分），禁止酌情给半分；仅当标答或受控异体字白名单明确允许时方可等价；若 Stage 1 盲读暴露单字偏旁错误，严禁借古诗先验覆盖为正确。",
      stage3Arbiter:
        "结合 4x 像素微距与同卷笔迹样本逐笔核查争议汉字的偏旁、点撇与封口结构；确认错别字、漏字或倒序果断判 incorrect，严禁被古诗文语言惯性洗白。",
      rubricBuild:
        "默写与字词题须一空一问原子拆分，锁定 literalMatchPolicy=\"strict_literal\" 与 finalAnswerPolicy=\"full_credit\"；若允许特定教材版本异体字，显式写入 finalAnswers 备选。"
    },
    point_matching: {
      stage1Blind:
        "去标答逐条忠实转录学生卷面作答全文与段落坐标，原样保留用词、分条编号与语病，严禁替学生补全专业术语或润色未写要点。",
      stage2Judge:
        "每条 satisfied 必须逐字引用学生卷面原话（evidenceQuote），禁止凭模板空话给分；阅读与鉴赏遵从“手法/特征+文本分析+情感/效果”及 any_k_cap 封顶；文言翻译须核对重点实词/虚词/活用/句式，若有效译词命中数为 0 则句意通顺度必须判 0 分。",
      stage3Arbiter:
        "重点核验 evidenceQuote 是否真实存在于学生手写原卷（排查要点幻觉），并复核模糊字迹是否导致核心实词或鉴赏术语误读。",
      rubricBuild:
        "阅读与鉴赏拆分为独立 keypoint 并配置 scoringAggregation=\"any_k_cap\" 与 pointCapCount；文言翻译拆为若干重点词句 keypoint + 1 项 text 类型「句意通顺度」得分点；统一锁定 finalAnswerPolicy=\"process_required\"。"
    },
    rubric_band_essay: {
      stage1Blind:
        "大作文跳过逐字拆槽盲读，仅定位整篇边界、标题是否存在、按方格纸行列估算有效字数并标记典型优劣句与错别字坐标，严禁逐字抄录耗尽输出 Token。",
      stage2Judge:
        "参照锚卷标尺与四档矩阵（一类 51-60、二类 43-50、三类 35-42、四类 0-34）审定切题立意、思辨深度、结构与语言，客观汇报估计字数、缺题标志与不重复错别字数；最高档须审慎保留满分顶格（常规优秀佳作落于档内中位，仅立意与表达近乎无可挑剔的标杆卷方顶格给满）；确保分档与维度累计分一致，压线字数标复核。",
      stage3Arbiter:
        "复核切题与跑题/套作定性、方格纸压线字数核数（770-810 字及 400 字底线附近）以及分档与子维总分越界冲突，存疑样本一律转人工终审。",
      rubricBuild:
        "配置 scoringAggregation=\"band_matrix\"、finalAnswerPolicy=\"process_required\"、paperStyle=\"grid_800\"、四档 bandDefinitions 与 globalDeductions（缺题扣 2 分、不足 800 字每少 50 字扣 1 分、不足 400 字封顶四类、错别字每字扣 1 分上限 3 分）。"
    }
  },
  defaultPaperStyleByParadigm: {
    atomic_blank: "lined",
    point_matching: "lined",
    rubric_band_essay: "grid_800"
  },
  confusableCharacters: CHINESE_CONFUSABLE_CHARACTERS,
  controlledEquivalents: CHINESE_CONTROLLED_VARIANT_GROUPS,
  defaultWordCountRules: {
    essay_800: {
      minWords: 800,
      auditMarginWords: 30,
      stepWords: 50,
      deductPerStep: 1,
      floorCapWords: 400,
      floorCapMaxScore: 20,
      unit: "cjk_chars"
    },
    micro_writing_150: {
      minWords: 150,
      auditMarginWords: 15,
      stepWords: 30,
      deductPerStep: 1,
      floorCapWords: 80,
      floorCapMaxScore: 4,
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
};

export default CHINESE_SUBJECT_PACK;
