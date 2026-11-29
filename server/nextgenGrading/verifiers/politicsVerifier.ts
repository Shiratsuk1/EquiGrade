import type { FinalAnswerRule, NextGenConflictTrigger, ScorePoint } from "../../../shared/types.js";
import { POLITICS_SUBJECT_PACK } from "../../../shared/subjectPacks/packs/politics.js";
import type { PhysicsAnswerComparisonStatus } from "../../physicsAnswerEquivalence.js";
import type { SymbolicPrecheckSummary, SymbolicValueRelation } from "../types.js";
import type {
  AtomicAnswerVerifyInput,
  AtomicAnswerVerifyOutput,
  SubjectVerifierPlugin,
  SubjectivePointAuditFinding,
  SubjectivePointAuditInput,
  SubjectivePointAuditOutput
} from "./types.js";

type PoliticsScorePoint = ScorePoint & {
  dualLayerBinding?: boolean;
};

type ExtendedTrigger =
  | NextGenConflictTrigger
  | "keypoint_hallucination_audit"
  | "band_score_inconsistency"
  | "word_count_threshold_audit";

function asConflictTrigger(trigger: ExtendedTrigger): NextGenConflictTrigger {
  return trigger as NextGenConflictTrigger;
}

function normalizeCjk(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[\s\u3000"'“”‘’《》〈〉「」『』()（）[\]【】{}<>.,，。、;；:：!！?？·—–\-…~]/g, "")
    .trim();
}

function countCjk(raw: string): number {
  const m = raw.match(/[\u4e00-\u9fff]/g);
  return m ? m.length : 0;
}

function computeNgramContainment(query: string, source: string, n = 3): number {
  const q = normalizeCjk(query);
  const s = normalizeCjk(source);
  if (!q || !s) return 0;
  if (q.length < n) return s.includes(q) ? 1 : 0;
  const set = new Set<string>();
  for (let i = 0; i <= s.length - n; i += 1) {
    set.add(s.slice(i, i + n));
  }
  let hits = 0;
  const total = q.length - n + 1;
  for (let i = 0; i < total; i += 1) {
    if (set.has(q.slice(i, i + n))) hits += 1;
  }
  return total > 0 ? hits / total : 0;
}

/**
 * Fine-grained sub-modules within 《哲学与文化》 (e.g. 唯物论 vs 辩证法 vs 认识论 vs 唯物史观 vs 文化).
 * Gaokao politics frequently scopes a question strictly to "唯物辩证法" or "历史唯物主义",
 * where principles from another philosophy sub-module earn 0 points.
 */
export interface PoliticsSubModuleDef {
  id: string;
  parentModuleId: string;
  label: string;
  aliases: readonly string[];
  keywords: readonly string[];
}

export const PHILOSOPHY_SUBMODULES: readonly PoliticsSubModuleDef[] = [
  {
    id: "philosophy_materialism",
    parentModuleId: "philosophy_and_culture",
    label: "唯物论（探索世界本质）",
    aliases: ["唯物论", "辩证唯物论", "探索世界", "意识本质"],
    keywords: [
      "物质决定意识", "意识的能动作用", "意识对物质具有反作用", "意识是人脑特有的机能", "意识是人脑的机能",
      "人脑特有的机能", "对客观存在的能动反映", "自主意识", "主观能动性",
      "客观规律", "一切从实际出发", "实事求是", "规律的客观性", "尊重客观规律"
    ]
  },
  {
    id: "philosophy_epistemology",
    parentModuleId: "philosophy_and_culture",
    label: "认识论（探索认识奥秘）",
    aliases: ["认识论", "探索认识", "实践观", "真理观"],
    keywords: [
      "实践是认识的基础", "实践决定认识", "实践是认识的来源", "实践是检验认识真理性的唯一标准",
      "实践的产物", "实践观", "实践主体", "社会历史性", "直接现实性", "认识工具", "延伸工具",
      "认识与改造世界", "认识和改造世界", "改造客观世界",
      "真理的客观性", "真理的条件性", "真理的具体性", "认识具有反复性", "认识具有无限性", "感性认识", "理性认识"
    ]
  },
  {
    id: "philosophy_dialectics",
    parentModuleId: "philosophy_and_culture",
    label: "唯物辩证法",
    aliases: ["唯物辩证法", "辩证法", "联系观", "发展观", "矛盾观"],
    keywords: [
      "联系的普遍性", "联系的客观性", "联系的多样性", "整体与部分", "系统优化",
      "发展的实质", "发展的普遍性", "量变与质变", "量变是质变的必要准备", "前进性与曲折性",
      "矛盾的对立统一", "矛盾的同一性", "矛盾的斗争性", "矛盾的普遍性", "矛盾的特殊性",
      "具体问题具体分析", "主要矛盾", "次要矛盾", "矛盾的主要方面", "两点论与重点论", "辩证否定"
    ]
  },
  {
    id: "philosophy_historical_materialism",
    parentModuleId: "philosophy_and_culture",
    label: "唯物史观（寻觅社会真谛/实现人生价值）",
    aliases: ["唯物史观", "历史唯物主义", "社会历史观", "价值观"],
    keywords: [
      "社会存在决定社会意识", "社会意识具有相对独立性", "生产力决定生产关系", "经济基础决定上层建筑",
      "改革是社会主义制度的自我完善", "人民群众是历史的创造者", "群众观点", "群众路线",
      "价值观的导向作用", "价值判断与价值选择", "劳动和奉献中创造价值", "社会历史主体"
    ]
  },
  {
    id: "philosophy_culture",
    parentModuleId: "philosophy_and_culture",
    label: "文化传承与文化创新",
    aliases: ["文化传承", "文化创新", "文化知识", "文化生活", "文化角度"],
    keywords: [
      "中华优秀传统文化", "创造性转化", "创新性发展", "中华民族精神", "爱国主义",
      "文化自信", "文化功能", "文化交流", "文化交融", "文化多样性", "文化强国", "社会主义核心价值观", "革命文化", "社会主义先进文化"
    ]
  }
];

const MODULE_SCOPE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  economy_and_society: ["经济与社会", "《经济与社会》", "经济角度", "经济学知识", "经济生活"],
  politics_and_rule_of_law: ["政治与法治", "《政治与法治》", "政治生活", "法治角度"],
  philosophy_and_culture: ["哲学与文化", "《哲学与文化》", "哲学知识", "哲学角度"],
  law_and_life: ["法律与生活", "《法律与生活》", "法律知识", "民法典", "法律角度"],
  contemporary_international: ["当代国际政治与经济", "《当代国际政治与经济》", "国际政治与经济", "国际关系"],
  logic_and_thinking: ["逻辑与思维", "《逻辑与思维》", "逻辑知识", "科学思维"]
};

export interface ResolvedPoliticsModuleScope {
  moduleIds: string[];
  subModuleIds: string[];
  labels: string[];
}

/**
 * Extracts explicit curriculum module boundaries declared in rubric metadata or question prompt.
 */
export function resolvePoliticsModuleScope(scopeText: string): ResolvedPoliticsModuleScope {
  const modules = POLITICS_SUBJECT_PACK.curriculumModules ?? [];
  const moduleIds: string[] = [];
  const subModuleIds: string[] = [];
  const labels: string[] = [];

  for (const mod of modules) {
    const aliases = MODULE_SCOPE_ALIASES[mod.id] ?? [mod.label];
    if (aliases.some((alias) => scopeText.includes(alias)) || scopeText.includes(mod.id)) {
      moduleIds.push(mod.id);
      labels.push(`《${mod.label}》`);
    }
  }

  for (const sub of PHILOSOPHY_SUBMODULES) {
    if (sub.aliases.some((alias) => scopeText.includes(alias)) || scopeText.includes(sub.id)) {
      subModuleIds.push(sub.id);
      if (!moduleIds.includes(sub.parentModuleId)) {
        moduleIds.push(sub.parentModuleId);
      }
      labels.push(sub.label);
    }
  }

  return {
    moduleIds: [...new Set(moduleIds)],
    subModuleIds: [...new Set(subModuleIds)],
    labels: [...new Set(labels)]
  };
}

export interface PoliticsModuleBoundaryAudit {
  violated: boolean;
  requiredLabels: string[];
  detectedInScopeTerms: string[];
  detectedOutOfScopeModules: Array<{ id: string; label: string; matchedTerms: string[] }>;
  reason: string;
}

/**
 * Hard curriculum module boundary isolation audit:
 * If a question/point requires a specific politics module (or philosophy sub-module) and the student
 * exclusively invokes signature principles from an out-of-scope module, flags a zero-tolerance violation.
 */
export function auditPoliticsModuleBoundary(params: {
  scopeText: string;
  studentText: string;
}): PoliticsModuleBoundaryAudit {
  const scope = resolvePoliticsModuleScope(params.scopeText);
  if (scope.moduleIds.length === 0 && scope.subModuleIds.length === 0) {
    return {
      violated: false,
      requiredLabels: [],
      detectedInScopeTerms: [],
      detectedOutOfScopeModules: [],
      reason: "未声明限定知识模块边界。"
    };
  }

  const modules = POLITICS_SUBJECT_PACK.curriculumModules ?? [];
  const detectedInScopeTerms: string[] = [];
  const detectedOutOfScopeModules: Array<{ id: string; label: string; matchedTerms: string[] }> = [];

  // Check top-level 6 modules
  for (const mod of modules) {
    const hits = mod.keywords.filter((kw) => params.studentText.includes(kw));
    if (hits.length === 0) continue;
    if (scope.moduleIds.includes(mod.id)) {
      // If sub-modules within philosophy_and_culture are explicitly scoped, handle below
      if (mod.id !== "philosophy_and_culture" || scope.subModuleIds.length === 0) {
        detectedInScopeTerms.push(...hits);
      }
    } else {
      detectedOutOfScopeModules.push({
        id: mod.id,
        label: `《${mod.label}》`,
        matchedTerms: hits
      });
    }
  }

  // Check fine-grained philosophy sub-modules when explicitly scoped
  if (scope.subModuleIds.length > 0) {
    for (const sub of PHILOSOPHY_SUBMODULES) {
      const hits = sub.keywords.filter((kw) => params.studentText.includes(kw));
      if (hits.length === 0) continue;
      if (scope.subModuleIds.includes(sub.id)) {
        detectedInScopeTerms.push(...hits);
      } else {
        detectedOutOfScopeModules.push({
          id: sub.id,
          label: sub.label,
          matchedTerms: hits
        });
      }
    }
  }

  const uniqueInScope = [...new Set(detectedInScopeTerms)];
  const violated = uniqueInScope.length === 0 && detectedOutOfScopeModules.length > 0;
  const outSummary = detectedOutOfScopeModules
    .map((m) => `${m.label}（${m.matchedTerms.slice(0, 3).join("、")}）`)
    .join("；");

  return {
    violated,
    requiredLabels: scope.labels,
    detectedInScopeTerms: uniqueInScope,
    detectedOutOfScopeModules,
    reason: violated
      ? `知识模块越界零容忍：题目限定「${scope.labels.join("、")}」，卷面原理仅命中越界模块 ${outSummary}，不得给分。`
      : "知识模块边界核验通过。"
  };
}

export interface PoliticsDualLayerAudit {
  hasTextbookPrinciple: boolean;
  hasMaterialAnalysis: boolean;
  matchedPrinciples: string[];
  matchedMaterialAnchors: string[];
  status: "both_present" | "principle_only" | "material_only" | "neither";
  reason: string;
}

const GENERIC_QUESTION_STOPWORDS = new Set([
  "材料", "结合", "运用", "知识", "分析", "说明", "原因", "意义", "措施", "如何", "为什么",
  "我国", "国家", "政府", "社会", "人民", "发展", "建设", "推进", "坚持", "加强", "实现",
  "经济", "政治", "文化", "法律", "哲学", "逻辑", "思维", "问题", "方面", "重要", "作用",
  "推动", "促进", "提高", "完善", "保障", "维护", "要求", "体现", "表明", "观点", "评析", "辨析",
  "过程", "过程中", "举措", "做法", "背景", "情况", "工作", "生活", "群众", "市民", "居民"
]);

const QUESTION_PROMPT_SPLIT_REGEX = /(?:请?结合(?:上述)?材料|请?运用《|分析说明|评析(?:该|这一|上述)观点|辨析(?:该|这一|上述)观点|谈谈你对)/;

const MATERIAL_LEADING_VERB_REGEX = /^(?:设立|减免|依托|撮合|推动|实行|开展|通过|利用|打造|建设|实现|加快|深化|出台|制定|颁布|推行|实施|落实|执行|发布|建立|健全|完善|推进|强化|规范|坚持|鼓励|引导|支持|组织|召开|邀请|畅通|搭建|开通|优化|聚焦|围绕|全面|深入|积极|大力|依法|严格|持续|进一步|向|为|把|将|对|与|和|并|及|的|了|在|以)+/;

const MATERIAL_CLAUSE_SPLIT_REGEX = /(?:设立|减免|依托|撮合|推动|实行|开展|通过|利用|打造|建设|实现|加快|深化|出台|制定|颁布|推行|实施|落实|执行|发布|建立|健全|完善|推进|强化|规范|坚持|鼓励|引导|支持|组织|召开|邀请|畅通|搭建|开通|优化|聚焦|围绕|以及|同时|全面|深入|积极|大力|依法|严格|持续|进一步|向|为|把|将|对|与|和|并|及|的|了|在|以)/;

function extractMaterialBodyText(questionText: string): string {
  const trimmed = questionText.trim();
  if (!trimmed) return "";
  const sentences = trimmed.split(/[。！？!?\n；;]+/).map((s) => s.trim()).filter(Boolean);
  const materialParts: string[] = [];
  for (const sent of sentences) {
    const promptMatch = QUESTION_PROMPT_SPLIT_REGEX.exec(sent);
    if (!promptMatch) {
      materialParts.push(sent);
    } else if (promptMatch.index >= 8) {
      const prefix = sent.slice(0, promptMatch.index).replace(/[，,、：:\s]+$/, "").trim();
      if (prefix.length >= 6) {
        materialParts.push(prefix);
      }
    }
  }
  return materialParts.join("。");
}

function extractMaterialAnchorSets(questionText: string): {
  concreteAnchors: string[];
  materialCitedModuleTerms: string[];
} {
  const materialBody = extractMaterialBodyText(questionText);
  if (!materialBody) {
    return { concreteAnchors: [], materialCitedModuleTerms: [] };
  }

  const allModuleTerms = (POLITICS_SUBJECT_PACK.curriculumModules ?? []).flatMap((m) => m.keywords);
  const moduleTermSet = new Set(allModuleTerms);
  const concreteAnchors = new Set<string>();
  const materialCitedModuleTerms = new Set<string>();

  const addCandidate = (rawToken: string, allowModuleTermAsCited = true) => {
    const cleaned = rawToken.trim().replace(MATERIAL_LEADING_VERB_REGEX, "").trim();
    if (cleaned.length < 2 || cleaned.length > 14) return;
    if (GENERIC_QUESTION_STOPWORDS.has(cleaned)) return;
    if (!/^[\u4e00-\u9fffA-Za-z0-9.%]+$/.test(cleaned)) return;
    if (moduleTermSet.has(cleaned)) {
      if (allowModuleTermAsCited) materialCitedModuleTerms.add(cleaned);
      return;
    }
    concreteAnchors.add(cleaned);
  };

  // Detect textbook terms explicitly cited inside the factual material body (e.g. "政务公开", "产业链")
  for (const term of allModuleTerms) {
    if (term.length >= 3 && materialBody.includes(term)) {
      materialCitedModuleTerms.add(term);
    }
  }

  // Extract quoted terms, named entities, and concrete policy/regulation/governance nouns
  const entityPatterns = [
    /[“"《「]([\u4e00-\u9fffA-Za-z0-9]{2,14})[”"》」]/g,
    /([A-Za-z0-9\u4e00-\u9fff]{1,6}(?:市|省|县|区|村|镇|乡|社区|街道|企业|公司|集团|平台|基金|法院|检察院|合作社|产业园|基地|学校|医院|订单|税费|条例|法规|办法|法案|清单|机制|工程|项目|热线|大厅|窗口|中心|试点|听证会|听证|公示|议事会|联系点|补贴|方案|制度|举措))/g,
    /(\d+(?:\.\d+)?(?:%|亿元|万元|万|亿|余|名|家|项|条|年))/g
  ];
  for (const pattern of entityPatterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(materialBody)) !== null) {
      const token = (match[1] ?? "").trim();
      if (!token) continue;
      addCandidate(token);
      // Also extract compact 2-6 char noun core ending with the matched suffix (e.g. "制定环保条例" -> "环保条例")
      const trimmedVerb = token.replace(MATERIAL_LEADING_VERB_REGEX, "");
      if (trimmedVerb.length >= 2 && trimmedVerb !== token) {
        addCandidate(trimmedVerb);
      }
    }
  }

  // Extract distinctive concrete content noun phrases from material sentences
  const sentences = materialBody
    .split(/[。！？!?\n；;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);

  for (const sent of sentences) {
    const clauses = sent
      .split(/[，,、：:（）()“”"'《》「」\s]+/)
      .flatMap((c) => c.split(MATERIAL_CLAUSE_SPLIT_REGEX))
      .map((c) => c.trim())
      .filter((c) => c.length >= 2 && c.length <= 14);
    for (const chunk of clauses) {
      addCandidate(chunk);
    }
  }

  return {
    concreteAnchors: [...concreteAnchors],
    materialCitedModuleTerms: [...materialCitedModuleTerms]
  };
}

/**
 * Extracts concrete domain-specific material entities/anchors from the question stem
 * (excluding generic prompt verbs and abstract prompt-only textbook jargon).
 */
export function extractMaterialContextAnchors(questionText: string): string[] {
  const { concreteAnchors, materialCitedModuleTerms } = extractMaterialAnchorSets(questionText);
  return [...new Set([...concreteAnchors, ...materialCitedModuleTerms])];
}

const MATERIAL_LINKING_PHRASES = [
  "材料中", "在材料中", "结合材料", "该市", "该省", "该县", "该村", "该企业", "该公司", "该社区",
  "案例中", "本案中", "题中", "文中", "针对上述", "通过上述"
] as const;

/**
 * Dual-layer binding audit:
 * Checks both Layer A (textbook core principle terminology) and Layer B (concrete material analysis).
 */
export function auditPoliticsDualLayerBinding(params: {
  studentEvidenceText: string;
  questionText: string;
  pointExpected?: string;
}): PoliticsDualLayerAudit {
  const text = params.studentEvidenceText.trim();
  const allModuleTerms = (POLITICS_SUBJECT_PACK.curriculumModules ?? []).flatMap((m) => m.keywords);
  const moduleTermSet = new Set(allModuleTerms);
  const matchedPrinciples = allModuleTerms.filter((kw) => text.includes(kw));

  // Also check theoretical terminology tokens mentioned in pointExpected (if length >= 4)
  if (params.pointExpected) {
    const expectedTerms = params.pointExpected
      .split(/[，,。；;、\s+＋()（）:：]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 4 && t.length <= 12);
    for (const term of expectedTerms) {
      if (text.includes(term) && !matchedPrinciples.includes(term)) {
        matchedPrinciples.push(term);
      }
    }
  }

  const { concreteAnchors, materialCitedModuleTerms } = extractMaterialAnchorSets(params.questionText);
  const matchedConcreteAnchors: string[] = [];
  for (const anchor of concreteAnchors) {
    if (text.includes(anchor)) {
      matchedConcreteAnchors.push(anchor);
    } else if (anchor.length >= 4) {
      // Allow partial 4-char prefix or suffix stem match for longer concrete material phrases
      // (e.g. "老旧小区改造" -> "老旧小区", "地方环保条例" -> "环保条例")
      const prefixStem = anchor.slice(0, 4);
      const suffixStem = anchor.slice(-4);
      if (!GENERIC_QUESTION_STOPWORDS.has(prefixStem) && !moduleTermSet.has(prefixStem) && text.includes(prefixStem)) {
        matchedConcreteAnchors.push(prefixStem);
      } else if (
        suffixStem !== prefixStem
        && !GENERIC_QUESTION_STOPWORDS.has(suffixStem)
        && !moduleTermSet.has(suffixStem)
        && text.includes(suffixStem)
      ) {
        matchedConcreteAnchors.push(suffixStem);
      }
    }
  }

  // Material-cited module terms (e.g. "政务公开" explicitly appearing in the factual material body)
  // count as valid material anchors when the student ALSO articulates a distinct principle or another concrete anchor,
  // preventing a single bare textbook term from self-satisfying both layers.
  const matchedCitedTerms = materialCitedModuleTerms.filter((term) => text.includes(term));
  const uniquePrinciples = [...new Set(matchedPrinciples)];
  const hasDistinctPrincipleBeyondCited = uniquePrinciples.some((p) => !matchedCitedTerms.includes(p));
  const usableCitedAnchors =
    matchedConcreteAnchors.length > 0 || hasDistinctPrincipleBeyondCited
      ? matchedCitedTerms
      : [];

  const matchedMaterialAnchors = [...new Set([...matchedConcreteAnchors, ...usableCitedAnchors])];

  const hasExplicitMaterialLinker = MATERIAL_LINKING_PHRASES.some((p) => text.includes(p));
  const hasTextbookPrinciple = uniquePrinciples.length > 0;
  const hasMaterialAnalysis =
    matchedMaterialAnchors.length > 0
    || (hasExplicitMaterialLinker && countCjk(text) >= 18);

  if (hasTextbookPrinciple && hasMaterialAnalysis) {
    return {
      hasTextbookPrinciple: true,
      hasMaterialAnalysis: true,
      matchedPrinciples: uniquePrinciples,
      matchedMaterialAnchors,
      status: "both_present",
      reason: "同时满足“教材核心原理术语 + 结合材料分析”双层绑定。"
    };
  }

  if (hasTextbookPrinciple && !hasMaterialAnalysis) {
    return {
      hasTextbookPrinciple: true,
      hasMaterialAnalysis: false,
      matchedPrinciples: uniquePrinciples,
      matchedMaterialAnchors: [],
      status: "principle_only",
      reason: `仅默写教材原理术语（${uniquePrinciples.slice(0, 3).join("、")}），未结合题干材料情境具体分析，按双层绑定规则封顶一半分。`
    };
  }

  if (!hasTextbookPrinciple && hasMaterialAnalysis) {
    return {
      hasTextbookPrinciple: false,
      hasMaterialAnalysis: true,
      matchedPrinciples: [],
      matchedMaterialAnchors,
      status: "material_only",
      reason: "仅停留在材料大白话复述，缺乏政治学科核心原理术语支撑，不得给予原理分。"
    };
  }

  return {
    hasTextbookPrinciple: false,
    hasMaterialAnalysis: false,
    matchedPrinciples: [],
    matchedMaterialAnchors: [],
    status: "neither",
    reason: "未检测到明确的教材核心原理术语及材料分析锚点。"
  };
}

export interface PoliticsDialecticalAudit {
  isDialecticalQuestion: boolean;
  hasStanceDeclaration: boolean;
  hasPositiveSide: boolean;
  hasNegativeOrLimitationSide: boolean;
  missingSides: Array<"stance" | "positive_side" | "negative_side">;
  reason: string;
}

const DIALECTICAL_QUESTION_REGEX = /(?:辨析|评析|评价(?:这一|上述|该)观点|如何看待这一观点|有人认为|该观点是否合理|谈谈你对这一观点的认识)/;
const STANCE_DECLARATION_REGEX = /(?:片面|不全面|不科学|有失偏颇|既有合理之处又有不足|合理之处|不正确|不完全正确|辩证看待|一分为二)/;
const POSITIVE_SIDE_REGEX = /(?:合理之处|合理性|积极作用|积极意义|积极影响|有道理|有一定道理|看到了|肯定|一方面|确实|有利于|能够.+提升|可取之处|正确之处)/;
const NEGATIVE_SIDE_REGEX = /(?:不足之处|存在不足|有不足|片面之处|不合理之处|本质局限|局限|但是|然而|却忽视|忽视了|忽略了|没有看到|另一方面|并非|不能仅仅|不能完全|无法完全|不能取代|无法取代|没有自主|不具备|不仅.+还|不仅.+而且|同时还需|还需要|弊端|错误之处|缺点|缺陷|短板)/;

/**
 * Audits two-sided dialectical reasoning on 辨析 / 评析 questions.
 */
export function auditPoliticsDialecticalSides(params: {
  questionContextText: string;
  studentTranscription: string;
}): PoliticsDialecticalAudit {
  const isDialecticalQuestion = DIALECTICAL_QUESTION_REGEX.test(params.questionContextText);
  if (!isDialecticalQuestion) {
    return {
      isDialecticalQuestion: false,
      hasStanceDeclaration: false,
      hasPositiveSide: false,
      hasNegativeOrLimitationSide: false,
      missingSides: [],
      reason: "非辨析/评析题型。"
    };
  }

  const text = params.studentTranscription;
  const hasStanceDeclaration = STANCE_DECLARATION_REGEX.test(text);
  const hasPositiveSide = POSITIVE_SIDE_REGEX.test(text);
  const hasNegativeOrLimitationSide = NEGATIVE_SIDE_REGEX.test(text);

  const missingSides: Array<"stance" | "positive_side" | "negative_side"> = [];
  if (!hasStanceDeclaration) missingSides.push("stance");
  if (!hasPositiveSide) missingSides.push("positive_side");
  if (!hasNegativeOrLimitationSide) missingSides.push("negative_side");

  const oneSided = (hasPositiveSide && !hasNegativeOrLimitationSide) || (!hasPositiveSide && hasNegativeOrLimitationSide);
  const reason = missingSides.length === 0
    ? "辨析题正反双侧辩证分析与定性表态完整。"
    : oneSided
      ? `辨析题缺失辩证另一侧面（缺少：${missingSides.join("、")}），仅做单边论证，须封顶半数以下并人工复核。`
      : `辨析题辩证结构不完整（缺少：${missingSides.join("、")}），需核查正反双侧采分点。`;

  return {
    isDialecticalQuestion: true,
    hasStanceDeclaration,
    hasPositiveSide,
    hasNegativeOrLimitationSide,
    missingSides,
    reason
  };
}

export interface PoliticsValueRedlineAudit {
  triggered: boolean;
  matchedCategories: string[];
  reason: string;
}

const VALUE_REDLINE_RULES: ReadonlyArray<{
  category: string;
  pattern: RegExp;
}> = [
  {
    category: "国家主权与领土完整红线争议",
    pattern: /(?:分裂国家|独立建国|否认主权|放弃主权|侵犯主权|领土分裂|一中一台|两个中国|破坏国家统一|反对国家统一|危害国家安全|颠覆国家政权)/
  },
  {
    category: "宪法根本制度与法治底线争议",
    pattern: /(?:废除宪法|推翻宪法|反对宪法|否定宪法|以暴制暴|暴力推翻|暴力抗法|无政府主义|鼓励违法|公然违法|无视法律|践踏法治|法律无用|法治毫无意义|不受法律约束)/
  },
  {
    category: "极端仇恨或违背公序良俗价值导向争议",
    pattern: /(?:种族歧视|民族仇恨|恐怖主义|极端主义|煽动暴力|歧视弱势群体|漠视生命|反人类)/
  }
];

/**
 * Mandatory human-review guard for value-orientation / constitutional / sovereignty redlines.
 * NEVER auto-finalizes; always routes to `requiresHumanReview = true` for teacher adjudication.
 */
export function auditPoliticsValueRedline(studentTranscription: string): PoliticsValueRedlineAudit {
  const matchedCategories: string[] = [];
  for (const rule of VALUE_REDLINE_RULES) {
    if (rule.pattern.test(studentTranscription)) {
      matchedCategories.push(rule.category);
    }
  }
  if (matchedCategories.length === 0) {
    return {
      triggered: false,
      matchedCategories: [],
      reason: "未触发价值导向红线预警。"
    };
  }
  return {
    triggered: true,
    matchedCategories,
    reason: `检测到涉及「${matchedCategories.join("、")}」的敏感或争议价值导向表述，按合规红线严禁系统自动终局裁定，必须强制交由教师本人人工复核。`
  };
}

function checkConfusableTerms(
  studentExpr: string,
  rules: readonly FinalAnswerRule[]
): { correct: string; wrong: string; note?: string } | null {
  const entries = POLITICS_SUBJECT_PACK.confusableCharacters ?? [];
  const ruleText = rules.map((r) => r.expression).join(" ");
  for (const entry of entries) {
    if (!ruleText.includes(entry.correct)) continue;
    for (const wrong of entry.confusables) {
      if (studentExpr.includes(wrong) && !studentExpr.includes(entry.correct)) {
        return { correct: entry.correct, wrong, note: entry.note };
      }
    }
  }
  return null;
}

function normalizeChoice(raw: string, patternStr: string): string | null {
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[\s,，、;；.。()（）[\]{}$\\]/g, "")
    .toUpperCase();
  if (!cleaned) return null;
  let regex: RegExp;
  try {
    regex = new RegExp(patternStr, "i");
  } catch {
    regex = /^[A-F]{1,6}$/i;
  }
  if (!regex.test(cleaned)) return null;
  return [...new Set(cleaned.split(""))].sort().join("");
}

function buildAtomicSummary(params: {
  subquestionId: string;
  effectiveExpression: string;
  status: PhysicsAnswerComparisonStatus;
  reason: string;
  valueRelation: SymbolicValueRelation;
  matchingCandidates?: string[];
  nonMatchingCandidates?: string[];
}): SymbolicPrecheckSummary {
  return {
    subquestionId: params.subquestionId,
    effectiveExpression: params.effectiveExpression,
    effectiveMatchStatus: params.status,
    effectiveReason: params.reason,
    valueRelation: params.valueRelation,
    precisionRelation: "not_applicable",
    significantFiguresExpected: null,
    significantFiguresObserved: null,
    significantFiguresSatisfied: null,
    matchingCandidates: params.matchingCandidates ?? [],
    nonMatchingCandidates: params.nonMatchingCandidates ?? [],
    promptDigest: `[${params.subquestionId}] 政治确定性预检="${params.effectiveExpression || "(空)"}" -> ${params.status}（${params.reason}）`
  };
}

export function verifyPoliticsAtomicAnswer(
  input: AtomicAnswerVerifyInput
): AtomicAnswerVerifyOutput | null {
  const trimmed = input.studentExpr.trim();
  if (!trimmed || input.rules.length === 0) return null;

  const confusable = checkConfusableTerms(trimmed, input.rules);
  if (confusable) {
    const vetoReason = `政治核心术语易混词错写拦截：卷面作答含「${confusable.wrong}」，正确术语为「${confusable.correct}」${confusable.note ? `（${confusable.note}）` : ""}。`;
    return {
      summary: buildAtomicSummary({
        subquestionId: input.subquestion.id,
        effectiveExpression: trimmed,
        status: "contradictory",
        reason: vetoReason,
        valueRelation: "unequal",
        nonMatchingCandidates: [trimmed]
      }),
      vetoReason,
      extraConflictTriggers: ["score_sensitive_ambiguity"]
    };
  }

  const domainPattern = input.subquestion.choiceDomainPattern
    ?? POLITICS_SUBJECT_PACK.verifierPolicy.defaultChoiceDomainPattern;
  const normalizedRules = input.rules
    .map((r) => normalizeChoice(r.expression, domainPattern))
    .filter((v): v is string => Boolean(v));
  if (normalizedRules.length === input.rules.length) {
    const studentChoice = normalizeChoice(trimmed, domainPattern);
    if (studentChoice) {
      const matched = normalizedRules.includes(studentChoice);
      return {
        summary: buildAtomicSummary({
          subquestionId: input.subquestion.id,
          effectiveExpression: studentChoice,
          status: matched ? "equivalent" : "contradictory",
          reason: matched ? `选项匹配（${studentChoice}）。` : `选项不匹配（卷面 ${studentChoice}，标答 ${normalizedRules.join("/")}）。`,
          valueRelation: matched ? "exact_equal" : "unequal",
          matchingCandidates: matched ? [studentChoice] : [],
          nonMatchingCandidates: matched ? [] : [studentChoice]
        })
      };
    }
  }

  return null;
}

function isPureStanceDeclarationPoint(point: PoliticsScorePoint): boolean {
  const pointMeta = `${point.title} ${point.description} ${point.expected}`;
  if (/(?:结合材料|材料分析|联系材料|结合案例)/.test(pointMeta)) {
    return false;
  }
  return /(?:定性判断|明确指出该观点|辩证定性|明确.*定性|指出其片面|观点片面|观点不科学|判断正误|表态)/.test(pointMeta);
}

function shouldEnforceDualLayer(point: PoliticsScorePoint, questionText: string): boolean {
  if (point.dualLayerBinding === true) return true;
  if (point.dualLayerBinding === false) return false;
  if (point.score < 2) return false;
  if (isPureStanceDeclarationPoint(point)) return false;
  const pointMeta = `${point.title} ${point.description}`;
  if (/(?:结合材料|材料分析|联系材料|结合案例|原理\s*[+＋]\s*材料)/.test(pointMeta)) {
    return true;
  }
  // Only implicitly enforce dual-layer binding on unlabeled points when the question explicitly
  // provides case material ("结合材料") and the point carries substantive analysis weight (>=3).
  return /(?:结合材料|材料一|材料二|材料：)/.test(questionText) && point.score >= 3;
}

export function auditPoliticsSubjectiveResponse(
  input: SubjectivePointAuditInput
): SubjectivePointAuditOutput {
  const findings: SubjectivePointAuditFinding[] = [];
  const extraReviewReasons: string[] = [];
  const extraConflictTriggers = new Set<NextGenConflictTrigger>();

  const questionText = input.questionText ?? input.rubric.recognizedQuestionText ?? "";
  const transcription = input.studentTranscription.trim();
  const computedWordCount = countCjk(transcription);
  const pointMap = new Map<string, PoliticsScorePoint>(
    input.subquestion.scorePoints.map((pt) => [pt.id, pt as PoliticsScorePoint])
  );

  // 1. Value Redline Guard (highest priority compliance gate)
  if (transcription.length > 0) {
    const redline = auditPoliticsValueRedline(transcription);
    if (redline.triggered) {
      extraConflictTriggers.add("judge_uncertain_or_risk");
      findings.push({
        kind: "value_redline_review",
        subquestionId: input.subquestion.id,
        severity: "review_required",
        reason: redline.reason,
        conflictTrigger: "judge_uncertain_or_risk",
        requiresHumanReview: true
      });
      extraReviewReasons.push(redline.reason);
    }
  }

  // 2. Per-point checks: quote hallucination, module boundary hard isolation, dual-layer binding
  const subquestionScopeText = [
    input.subquestion.requiredModuleScope ?? "",
    input.subquestion.title,
    questionText
  ].join(" ");

  for (const decision of input.pointDecisions) {
    const point = pointMap.get(decision.pointId);
    if (!point) continue;

    // 2a. Quote grounding audit
    if (
      (decision.status === "satisfied" || decision.awardedScore > 0)
      && decision.evidenceQuote.trim().length >= 6
      && transcription.length >= 6
    ) {
      const grounding = computeNgramContainment(decision.evidenceQuote, transcription, 3);
      if (grounding < 0.3) {
        const trigger = asConflictTrigger("keypoint_hallucination_audit");
        extraConflictTriggers.add(trigger);
        findings.push({
          kind: "keypoint_hallucination",
          subquestionId: input.subquestion.id,
          pointId: decision.pointId,
          severity: "review_required",
          reason: `采分点「${point.title}」的 evidenceQuote 未能在卷面转录中有效锚定（重合度 ${(grounding * 100).toFixed(0)}%）。`,
          conflictTrigger: trigger,
          requiresHumanReview: true
        });
        extraReviewReasons.push(`政治采分点「${point.title}」引文与卷面不符，需人工复核。`);
      }
    }

    if (decision.status !== "satisfied" && decision.awardedScore <= 0) {
      continue;
    }

    const evidenceText = decision.evidenceQuote.trim() || transcription;

    // 2b. Knowledge Module Boundary Hard Isolation (zero tolerance)
    const pointScopeText = point.requiredModuleScope
      ? point.requiredModuleScope
      : subquestionScopeText;
    const moduleAudit = auditPoliticsModuleBoundary({
      scopeText: pointScopeText,
      studentText: evidenceText
    });
    if (moduleAudit.violated) {
      const trigger = asConflictTrigger("keypoint_hallucination_audit");
      extraConflictTriggers.add(trigger);
      findings.push({
        kind: "module_boundary_violation",
        subquestionId: input.subquestion.id,
        pointId: decision.pointId,
        severity: "cap_score",
        reason: `采分点「${point.title}」${moduleAudit.reason}`,
        conflictTrigger: trigger,
        requiresHumanReview: true,
        pointScoreCap: { pointId: decision.pointId, maxScore: 0 }
      });
      extraReviewReasons.push(`政治采分点「${point.title}」跨知识模块作答，已封顶 0 分并转复核。`);
      continue;
    }

    // 2c. Dual-layer binding ("教材核心原理术语 + 结合材料分析")
    if (shouldEnforceDualLayer(point, questionText) && questionText.trim().length >= 16) {
      const dualAudit = auditPoliticsDualLayerBinding({
        studentEvidenceText: evidenceText,
        questionText,
        pointExpected: point.expected
      });
      const halfCap = Math.max(0, Math.min(point.score - 0.5, Math.round(point.score * 0.5 * 2) / 2));
      if (dualAudit.status === "principle_only") {
        // Always emit deterministic pointScoreCap as double-insurance even if Stage 2 already
        // returned <= halfCap, while only escalating to human review when model over-awarded.
        const overAwarded = decision.awardedScore > halfCap;
        findings.push({
          kind: "causal_chain_gap",
          subquestionId: input.subquestion.id,
          pointId: decision.pointId,
          severity: "cap_score",
          reason: `采分点「${point.title}」${dualAudit.reason}`,
          requiresHumanReview: overAwarded,
          pointScoreCap: { pointId: decision.pointId, maxScore: halfCap }
        });
        if (overAwarded) {
          extraReviewReasons.push(`政治采分点「${point.title}」仅背原理未结合材料，触发双层绑定半扣分封顶。`);
        }
      } else if (dualAudit.status === "material_only") {
        const matCap = Math.max(0, Math.floor(point.score * 0.5));
        const overAwarded = decision.awardedScore > matCap;
        const trigger = asConflictTrigger("keypoint_hallucination_audit");
        if (overAwarded) {
          extraConflictTriggers.add(trigger);
          extraReviewReasons.push(`政治采分点「${point.title}」缺乏学科核心原理术语，触发双层绑定扣分复核。`);
        }
        findings.push({
          kind: "verbatim_copy_warning",
          subquestionId: input.subquestion.id,
          pointId: decision.pointId,
          severity: "cap_score",
          reason: `采分点「${point.title}」${dualAudit.reason}`,
          ...(overAwarded ? { conflictTrigger: trigger } : {}),
          requiresHumanReview: overAwarded,
          pointScoreCap: { pointId: decision.pointId, maxScore: matCap }
        });
      }
    }
  }

  // 3. Whole-subquestion dialectical two-sided audit (辨析题 / 评析题)
  if (transcription.length > 0) {
    const dialectical = auditPoliticsDialecticalSides({
      questionContextText: `${input.rubric.title} ${input.subquestion.title} ${questionText}`,
      studentTranscription: transcription
    });
    if (dialectical.isDialecticalQuestion) {
      const missingOneSide =
        !dialectical.hasPositiveSide || !dialectical.hasNegativeOrLimitationSide;
      if (missingOneSide) {
        const cap = Math.floor(input.subquestion.maxScore * 0.5);
        const rawSum = input.pointDecisions.reduce((acc, d) => acc + d.awardedScore, 0);
        const severity = rawSum > cap ? "cap_score" : "warning";
        findings.push({
          kind: "causal_chain_gap",
          subquestionId: input.subquestion.id,
          severity,
          reason: dialectical.reason,
          requiresHumanReview: severity === "cap_score",
          ...(severity === "cap_score" ? { capMaxScore: cap } : {})
        });
        if (severity === "cap_score") {
          extraConflictTriggers.add(asConflictTrigger("keypoint_hallucination_audit"));
          extraReviewReasons.push(`政治辨析题缺少辩证另一侧面，建议封顶至 ${cap}/${input.subquestion.maxScore} 分并人工复核。`);
        }
      }
    }
  }

  return {
    findings,
    computedWordCount,
    extraReviewReasons: [...new Set(extraReviewReasons)],
    extraConflictTriggers: [...extraConflictTriggers]
  };
}

export const politicsVerifierPlugin: SubjectVerifierPlugin = {
  subject: "politics",
  displayName: "思想政治学科 Pika 确定性校验与审计插件",
  verifyAtomicAnswer: verifyPoliticsAtomicAnswer,
  auditSubjectiveResponse: auditPoliticsSubjectiveResponse
};

export default politicsVerifierPlugin;
