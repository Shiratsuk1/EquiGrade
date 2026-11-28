import { z } from "zod";
import type { ModelConfigInput } from "../../shared/types.js";
import { callStructured } from "../../server/modelClient.js";
import { resolvePostGradingRoute } from "../../server/historyAnnotations.js";
import { sanitizeAnalyticsProse, normalizeBoardContrastLatex } from "../../server/learningAnalyticsProse.js";
import { resolveArchAModelEndpoint, verifyQuoteGrounded } from "./stage2-micro-coder.js";
import {
  COGNITIVE_MECHANISM_KEYS,
  ERROR_FAMILY_KEYS,
  MECHANISM_METADATA,
  type AblationConfig,
  type ArchADiagnosticReport,
  type GateViolation,
  type GroundedFindingItem,
  type NormalizedCohortDataset,
  type Stage2Output,
  type Stage3CognitiveGraph,
  type TeachingPlaybook,
  type VerificationGateAudit
} from "./types.js";

/**
 * Stage 4: Evidence-Gated Pedagogical Synthesis & Deterministic Claim-to-Evidence Verification Gate
 *
 * 1. Synthesizes deep pedagogical insights strictly from Stage 3 verified graph facts;
 * 2. Runs a deterministic Claim-to-Evidence Gate verifying:
 *    - Every recordId & studentCode exists in Stage 1 ground truth
 *    - Every count & denominator matches actual affectedRecordIds
 *    - Every evidenceQuote matches that specific student's actual script corpus
 *    - Zero generic pedagogical fluff phrases
 *    - Strict sample-scope guard (micro cohorts N<=6 cannot claim class-wide laws)
 *    - Strict anti-spurious-causality guard (co-occurrence edges cannot be upgraded to causal claims)
 * 3. If violations are detected, runs targeted repair passes + deterministic enforcement.
 */

// Comprehensive pedagogical fluff lexicon (zero tolerance)
export const PEDAGOGICAL_FLUFF_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "加强练习", regex: /加强(?:相关|针对性|课后|日常|专项|题目|习题)?练习/g },
  { label: "注意审题", regex: /(?:注意|认真|仔细|细致|强化)(?:读题|审题)/g },
  { label: "夯实基础", regex: /(?:夯实|巩固|打牢|强化)(?:学科)?基础(?:知识)?/g },
  { label: "提高计算准确性", regex: /提高计算(?:准确性|能力|准确率|水平)/g },
  { label: "举一反三", regex: /举一反三/g },
  { label: "查漏补缺", regex: /查漏补缺/g },
  { label: "多做练习", regex: /多做(?:同类|相关|类似)?(?:练习|题目|习题)/g },
  { label: "细心计算", regex: /细心计算/g },
  { label: "避免粗心", regex: /(?:避免|克服|杜绝)(?:粗心|马虎|大意|今后类似错误|类似错误)|(?:粗心大意|马虎大意|不够细心|不够认真)/g },
  { label: "掌握不牢", regex: /(?:理解不够透彻|掌握不够牢固|掌握不牢|运用不够熟练|有待进一步提高|有待加强)/g },
  { label: "培养能力", regex: /(?:培养|提升|增强|锻炼)(?:学生的)?(?:物理思维|逻辑思维|分析问题|综合运用|解题|审题)(?:与解决问题的)?能力/g },
  { label: "养成良好习惯", regex: /(?:养成(?:良好|仔细|认真)(?:的)?|端正)(?:解题|做题|答题|审题|检查|计算|学习)(?:习惯|态度)/g },
  { label: "强化训练", regex: /(?:加强|强化)(?:综合|专项|基础|针对性)?(?:训练|辅导|巩固|指导|讲解)/g },
  { label: "整理错题本", regex: /(?:及时复习|课后复习|温故知新|总结反思|整理错题本)/g },
  { label: "大杂烩标签", regex: /物理建模与代数计算错误|综合应用能力不足|知识点掌握不全面|解题规范性欠缺/g },
  { label: "融会贯通", regex: /融会贯通/g },
  { label: "平时多练", regex: /平时多(?:练|做|刷)/g }
];

const INTERNAL_JARGON_CLEANUP_RE: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:calc_algebra_slip)\b/g, "代数化简与数值计算失误"],
  [/\b(?:transcription_copy_slip)\b/g, "抄录与符号笔误"],
  [/\b(?:unit_sign_sigfig_omission)\b/g, "单位制、正负号或有效数字失范"],
  [/\b(?:stem_condition_oversight)\b/g, "审题漏读显性条件"],
  [/\b(?:core_concept_confusion)\b/g, "核心概念与物理量混淆"],
  [/\b(?:physical_law_misselection)\b/g, "物理规律误选或方程漏项"],
  [/\b(?:boundary_critical_omission)\b/g, "建模边界与临界条件遗漏"],
  [/\b(?:multi_process_breakdown)\b/g, "多过程拆解与状态衔接断裂"],
  [/\b(?:math_tool_prerequisite_gap)\b/g, "前置数学与图像几何工具断层"],
  [/\b(?:inefficient_strategy_path)\b/g, "策略路径低效"],
  [/\b(?:insufficient_evidence)\b/g, "卷面证据不足"],
  [/\b(?:blank_no_attempt)\b/g, "空白未动笔"],
  [/\b(?:standard_rubric)\b/g, "规范通解路径"],
  [/\b(?:momentum_theorem)\b/g, "动量定理路径"],
  [/\b(?:work_energy_theorem)\b/g, "动能定理路径"],
  [/\b(?:newton_kinematics)\b/g, "牛顿定律分段路径"],
  [/\b(?:micro_case_study)\b/g, "微样本个案范围"],
  [/\b(?:small_cohort)\b/g, "小样本范围"],
  [/\b(?:standard_cohort)\b/g, "标准样本范围"],
  [/\b(?:deepLossPoints|surfaceLossPoints|blankLossPoints|surfaceLossCount|deepLossCount|vectorDivergenceScore|mechanismJaccardDistance)\s*=?\s*/g, ""],
  [/\b(?:explicitPropagationCount)\s*=\s*/g, "显式跨问代入例数 "],
  [/\b(?:nBothFail)\s*=\s*/g, "两项同时失分 "],
  [/\b(?:nAFailBPass)\s*=\s*/g, "仅前项失分 "],
  [/\b(?:nAPassBFail)\s*=\s*/g, "仅后项失分 "],
  [/\b(?:nBothPass)\s*=\s*/g, "两项均通过 "],
  [/\b(?:fisherPValue)\s*=\s*/g, "双侧 Fisher 精确检验 p="],
  [/\b(?:phiCoefficient)\s*=\s*/g, "相关系数 phi="],
  [/\b(?:pFailBGivenFailA)\s*=\s*/g, "条件失分概率 "],
  [/\b(?:meanScoreRate)\s*=\s*/g, "平均得分率 "],
  [/\b(?:scopeTier)\s*=\s*/g, "样本范围等级 "],
  [/\b(?:coFailureEdges|sameScoreDivergences|insufficientEvidenceCases|ceilingBottlenecks|highLeverageTargets|strategyDivergences|falsifiableCheck)\b/g, "对应实证分析模块"],
  [/\b(?:not_satisfied|synthetic_missing|no_effective_answer|masteryRate|scoreRate|difficultyIndex|discriminationIndex|subquestionId|affectedRecordIds|evaluatedSampleCount|wroteWrongCount|pureBlankCount)\b/g, "对应统计指标"],
  [/置信度\s*(?:为|约|达|=|：|:)?\s*0\.\d+/g, "证据支持度较高"],
  [/\b(?:MC|SSDC|CF|CEIL|LEV)-\d{2}(?:[\/、～~-]\d{2})*\b/g, "对应错因簇"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "对应匿名样本"]
];

export const SMALL_SAMPLE_OVERINFERENCE_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "全班普遍", regex: /全班普遍/g },
  { label: "普遍存在", regex: /普遍存在/g },
  { label: "普遍现象", regex: /普遍现象/g },
  { label: "群体规律", regex: /(?:典型的)?群体(?:共性)?规律/g },
  { label: "大面积", regex: /大面积(?:出现|失分|薄弱|存在)/g },
  { label: "班级共性", regex: /班级(?:普遍)?共性/g },
  { label: "大多数同学", regex: /大多数(?:同学|学生)/g },
  { label: "广泛存在", regex: /广泛存在/g }
];

export const SPURIOUS_CAUSAL_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "必然导致", regex: /必然导致/g },
  { label: "直接造成后问失分", regex: /直接造成(?:后续|后问|下一问)/g },
  { label: "根本原因直接引发", regex: /根本原因(?:直接)?引发/g },
  { label: "存在确定因果", regex: /(?:存在|证实)(?:确定|明确)因果/g }
];

const findingSchema = z.object({
  findingId: z.string().min(1),
  sourceGraphNodeIds: z.array(z.string()).default([]),
  category: z.enum([
    "surface_vs_deep_mechanism",
    "same_score_different_cause",
    "prerequisite_or_cofailure",
    "high_scorer_ceiling",
    "low_scorer_high_leverage",
    "strategy_divergence",
    "epistemic_abstention"
  ]),
  title: z.string().min(1),
  subquestionIds: z.array(z.string().min(1)).min(1),
  errorFamily: z.enum(ERROR_FAMILY_KEYS),
  mechanisms: z.array(z.enum(COGNITIVE_MECHANISM_KEYS)).transform((arr) =>
    arr.length > 0 ? arr : (["correct_mastered"] as const)
  ),
  claimStatement: z.string().min(1),
  evidenceSupport: z.string().min(1),
  affectedCount: z.number().int().nonnegative(),
  denominator: z.number().int().positive(),
  affectedRecordIds: z.array(z.string()).default([]),
  affectedStudentCodes: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1),
  causalClaimLevel: z.enum([
    "verified_propagation",
    "statistical_prerequisite",
    "correlational_only",
    "descriptive_only",
    "case_observation"
  ]),
  falsificationOrLimitation: z.string().min(1),
  evidenceAnchors: z.array(z.object({
    recordId: z.string().default(""),
    studentCode: z.string().min(1),
    subquestionId: z.string().min(1),
    quote: z.string().min(1),
    role: z.enum(["primary_error", "contrast_peer", "exemplar", "abstain_noisy"]),
    annotation: z.string().min(1)
  })).transform((arr) => arr.slice(0, 4))
});

const synthesisOutputSchema = z.object({
  executiveSummary: z.string().min(1),
  surfaceVsDeepSummary: z.string().min(1),
  findings: z.array(findingSchema).min(1).max(10),
  teachingPlaybook: z.object({
    firstFiveMinutesHook: z.object({
      targetSubquestionId: z.string().min(1),
      openingQuestion: z.string().min(1),
      boardContrastEquationsLatex: z.string().min(1),
      contrastSampleCodes: z.array(z.string()).min(1).max(4),
      expectedStudentMisconceptionResponse: z.string().min(1),
      teacherPivotScript: z.string().min(1)
    }),
    lectureSequence: z.array(z.object({
      stepOrder: z.number().int().min(1),
      minutes: z.number().min(1).max(25),
      title: z.string().min(1),
      priority: z.enum(["critical", "high", "targeted"]),
      groundedDataAnchor: z.string().min(1),
      classroomAction: z.string().min(1),
      probingQuestion: z.string().min(1),
      samplePairCodes: z.array(z.string()).max(4)
    })).min(2).max(6),
    mechanismStratifiedDrills: z.array(z.object({
      drillId: z.string().min(1),
      targetMechanism: z.enum(COGNITIVE_MECHANISM_KEYS),
      targetCohortDescription: z.string().min(1),
      targetStudentCodes: z.array(z.string()).max(12),
      diagnosticContrastNote: z.string().min(1),
      variantProblemLatex: z.string().min(1),
      referenceSolutionLatex: z.string().min(1),
      verificationCheckpoints: z.array(z.string().min(1)).min(1).max(4)
    })).min(1).max(4)
  }),
  epistemicLimitations: z.array(z.string().min(1)).min(1).max(6)
});

const synthesisJsonSchema: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["executiveSummary", "surfaceVsDeepSummary", "findings", "teachingPlaybook", "epistemicLimitations"],
  properties: {
    executiveSummary: { type: "string" },
    surfaceVsDeepSummary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "findingId",
          "sourceGraphNodeIds",
          "category",
          "title",
          "subquestionIds",
          "errorFamily",
          "mechanisms",
          "claimStatement",
          "evidenceSupport",
          "affectedCount",
          "denominator",
          "confidence",
          "causalClaimLevel",
          "falsificationOrLimitation",
          "evidenceAnchors"
        ],
        properties: {
          findingId: { type: "string" },
          sourceGraphNodeIds: { type: "array", items: { type: "string" } },
          category: {
            type: "string",
            enum: [
              "surface_vs_deep_mechanism",
              "same_score_different_cause",
              "prerequisite_or_cofailure",
              "high_scorer_ceiling",
              "low_scorer_high_leverage",
              "strategy_divergence",
              "epistemic_abstention"
            ]
          },
          title: { type: "string" },
          subquestionIds: { type: "array", items: { type: "string" } },
          errorFamily: { type: "string", enum: [...ERROR_FAMILY_KEYS] },
          mechanisms: { type: "array", items: { type: "string", enum: [...COGNITIVE_MECHANISM_KEYS] } },
          claimStatement: { type: "string" },
          evidenceSupport: { type: "string" },
          affectedCount: { type: "integer" },
          denominator: { type: "integer" },
          confidence: { type: "number" },
          causalClaimLevel: {
            type: "string",
            enum: [
              "verified_propagation",
              "statistical_prerequisite",
              "correlational_only",
              "descriptive_only",
              "case_observation"
            ]
          },
          falsificationOrLimitation: { type: "string" },
          evidenceAnchors: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["recordId", "studentCode", "subquestionId", "quote", "role", "annotation"],
              properties: {
                recordId: { type: "string" },
                studentCode: { type: "string" },
                subquestionId: { type: "string" },
                quote: { type: "string" },
                role: { type: "string", enum: ["primary_error", "contrast_peer", "exemplar", "abstain_noisy"] },
                annotation: { type: "string" }
              }
            }
          }
        }
      }
    },
    teachingPlaybook: {
      type: "object",
      additionalProperties: false,
      required: ["firstFiveMinutesHook", "lectureSequence", "mechanismStratifiedDrills"],
      properties: {
        firstFiveMinutesHook: {
          type: "object",
          additionalProperties: false,
          required: [
            "targetSubquestionId",
            "openingQuestion",
            "boardContrastEquationsLatex",
            "contrastSampleCodes",
            "expectedStudentMisconceptionResponse",
            "teacherPivotScript"
          ],
          properties: {
            targetSubquestionId: { type: "string" },
            openingQuestion: { type: "string" },
            boardContrastEquationsLatex: { type: "string" },
            contrastSampleCodes: { type: "array", items: { type: "string" } },
            expectedStudentMisconceptionResponse: { type: "string" },
            teacherPivotScript: { type: "string" }
          }
        },
        lectureSequence: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: [
              "stepOrder",
              "minutes",
              "title",
              "priority",
              "groundedDataAnchor",
              "classroomAction",
              "probingQuestion",
              "samplePairCodes"
            ],
            properties: {
              stepOrder: { type: "integer" },
              minutes: { type: "number" },
              title: { type: "string" },
              priority: { type: "string", enum: ["critical", "high", "targeted"] },
              groundedDataAnchor: { type: "string" },
              classroomAction: { type: "string" },
              probingQuestion: { type: "string" },
              samplePairCodes: { type: "array", items: { type: "string" } }
            }
          }
        },
        mechanismStratifiedDrills: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: [
              "drillId",
              "targetMechanism",
              "targetCohortDescription",
              "targetStudentCodes",
              "diagnosticContrastNote",
              "variantProblemLatex",
              "referenceSolutionLatex",
              "verificationCheckpoints"
            ],
            properties: {
              drillId: { type: "string" },
              targetMechanism: { type: "string", enum: [...COGNITIVE_MECHANISM_KEYS] },
              targetCohortDescription: { type: "string" },
              targetStudentCodes: { type: "array", items: { type: "string" } },
              diagnosticContrastNote: { type: "string" },
              variantProblemLatex: { type: "string" },
              referenceSolutionLatex: { type: "string" },
              verificationCheckpoints: { type: "array", items: { type: "string" } }
            }
          }
        }
      }
    },
    epistemicLimitations: { type: "array", items: { type: "string" } }
  }
};

const STAGE4_SYSTEM_PROMPT = `你是【衡准 EquiGrade · 图谱锚定认知诊断合成引擎】的首席教研架构师。
你将收到经确定性图谱挖掘出的完整统计事实、细粒度错因微聚类、同分异因隐性分层、跨步/跨问共现与前置依赖检验（含 Fisher 精确检验 p 值与虚假相关警报）、高分段隐性短板、低分段高杠杆提分点、策略路径分化以及证据不足弃权清单。

六大强制铁律（违反任意一条将被确定性校验闸门拦截重写）：
1. 【零编造与严格逐字锚定】：
   - 所有 recordId、studentCode（如“样本 #003”）、subquestionId、人数、百分比、均值、引文 quote 必须 100% 逐字抄自输入的图谱节点！
   - 每条 finding 必须把其依据的图谱节点编号（如 "MC-01"、"SSDC-01"、"CF-01"、"CEIL-01"、"LEV-01"）填入 sourceGraphNodeIds，后端将据图谱自动无损水合完整受影响名单；affectedRecordIds 与 affectedStudentCodes 可留空数组 []（或只填代表样例），严禁虚构或手抄长串 UUID！
   - 每条 evidenceAnchor 的 quote 必须逐字取自该生在输入图谱中的真实卷面摘录！
2. 【精准区分「表面执行失误」与「深层认知建模缺陷」】：
   - 明确拆解并对比两类错因占比与失分结构，严禁把计算粗心/有效数字/单位符号失误与核心概念/物理规律/边界建模缺陷混为一谈。
3. 【深挖教师肉眼不可见的群体盲区】：
   - 若输入图谱检测到「同分异因隐性分层（sameScoreDivergences）」，必须至少产出 1 条 category="same_score_different_cause" 的深度发现，指明同分学生各自卡在截然不同的步骤与错因，并用真实正反/对照双卷锚定！
   - 若检测到「高分段天花板短板（ceilingBottlenecks）」或「低分段高杠杆提分点（highLeverageTargets）」或「策略路径分化（strategyDivergences）」，优先转化为独立 finding！
4. 【严格反虚假因果与小样本克制】：
   - 面对 coFailureEdges：只有 relationType="explicit_propagation" 才允许使用 causalClaimLevel="verified_propagation"；relationType="prerequisite_dependency" 只能用 "statistical_prerequisite" 并明示统计相关而非必然因果；relationType="co_occurrence_only" 或 "spurious_high_base_rate" 必须使用 "correlational_only"，并主动提醒教师不可把伴随共现误判为因果传递！
   - 当 epistemicProfile.scopeTier === "micro_case_study"（样本数 ≤ 6）时：所有发现的 causalClaimLevel 必须为 "case_observation" 或 "descriptive_only"；**严禁出现“全班普遍/普遍存在/群体规律/大面积/班级共性/大多数同学”等超样本外推词汇**，必须在 executiveSummary 与 epistemicLimitations 中明确交代“仅限当前 N 份抽样个案观察，不可外推至全班”！
   - 当存在 insufficientEvidenceCases（OCR/涂改/模糊弃权案例）时，必须在 epistemicLimitations 中如实披露弃权样本编号与原因，严禁对这些样本脑补错误心智模型！
5. 【绝对零空泛套话（Anti-Fluff 零容忍）】：
   - 严禁出现以下任何空泛废话：“加强练习、注意审题、仔细审题、认真读题、夯实基础、巩固基础、提高计算准确性、举一反三、查漏补缺、多做练习、细心计算、避免粗心、杜绝马虎、养成良好习惯、强化训练、融会贯通、端正学习态度、平时多练”！
   - 每一条教学处方必须绑定到本题具体物理量、具体方程、具体错式和具体反例追问！
6. 【一线教师极高可执行性】：
   - firstFiveMinutesHook：精确设计前 5 分钟课堂讲评切入点（抛出哪一句直击盲区的口头追问、黑板写哪两行正误对照板书式、投屏哪两份匿名样本编号对比、预期学生会怎么误答、教师如何用极端反例/量纲法一刀劈开）。
   - mechanismStratifiedDrills：严格按「错因机制簇（而非笼统的高/中/低分）」分层设计变式训练与自检清单，指明目标学生样本编号与诊断对照要点。
   - 【物理自洽性与真变式硬门禁】：
     * 严禁对纯选择题字母（如 B、D、BC）或与标答量纲完全相同的错式（如 $\\sqrt{3\\mu_0 g x_0}$ vs $\\sqrt{\\mu_0 g x_0}$）套用“量纲检查”！设计追问前必须自检该极端反例或物理判据是否**真正能区分错式与正式**（例如同量纲系数错用耗能判据/极限 $v=0$ 或受力对象检验；选择题用“删去该操作后实验规律是否仍可测得”检验）！
     * mechanismStratifiedDrills 中的变式题必须**更换具体参数或物理情境**（严禁直接照搬原题数字原题重演），且按不同错因机制分设独立验收判据！
   - 【确定性主线锚定（保障跨折半稳定性）】：
     * 必须严格遵循输入 canonicalSynthesisPlan 指定的 primaryHookSubqId 作为 firstFiveMinutesHook.targetSubquestionId，并优先沿 canonicalFindingSlots 顺序展开核心发现，使用题干与评分标准中的规范物理术语（见 rubricPhysicsTerms），避免同批不同抽样间术语与焦点随机漂移！
   - 物理公式与符号用成对 $...$ 包裹，boardContrastEquationsLatex 仅写纯 LaTeX（汉字用 \\text{...}，换行用 \\\\[4pt]，不外包 $$）。
   - 【零工程黑话铁律】：面向教师的正文（executiveSummary / title / claimStatement / evidenceSupport / classroomAction / epistemicLimitations 等）一律使用自然中文教学语言，严禁出现任何英文 JSON 字段名、内部枚举或图谱节点编号（严禁写 deepLossPoints、nBothFail、pFailBGivenFailA、scopeTier、standard_rubric、MC-01、CF-15、CEIL-01、LEV-01 等；节点编号仅填入 sourceGraphNodeIds 字段！）。
   - 【高密度精炼预算】：输出 4～6 条含金量最高的 findings（每条 claimStatement ≤ 120 字、evidenceSupport ≤ 160 字、evidenceAnchors 1～2 条），lectureSequence 3～4 步，mechanismStratifiedDrills 2～3 组，epistemicLimitations 2～4 条。杜绝车轱辘重复，力求每句话都携带具体方程、数据或匿名样本锚点！

只输出严格符合 JSON Schema 的对象。`;

function buildCanonicalSynthesisPlan(
  dataset: NormalizedCohortDataset,
  graph: Stage3CognitiveGraph
): Record<string, unknown> {
  // Deterministic priority: rank subquestions by total points lost (stable across split halves!)
  const rankedSubqs = [...graph.subquestionSummaries]
    .map((sq) => ({
      subquestionId: sq.subquestionId,
      title: sq.title,
      totalLost: Math.round((sq.maxScore - sq.meanScore) * sq.evaluatedCount * 100) / 100,
      scoreRate: sq.scoreRate
    }))
    .sort((a, b) => b.totalLost - a.totalLost || a.subquestionId.localeCompare(b.subquestionId));

  const majorDivergence = graph.sameScoreDivergences[0];
  const isDominantSameScore = Boolean(
    majorDivergence && majorDivergence.totalStudentsInBand / Math.max(1, dataset.sampleCount) >= 0.45
  );
  const primaryHookSubqId = rankedSubqs[0]?.subquestionId ?? dataset.rubricSubquestions[0]?.id ?? "1";

  const slots: Array<{ slot: number; focusType: string; nodeId: string; targetSubqs: string[]; instruction: string }> = [];
  let slotNum = 1;
  if (majorDivergence) {
    slots.push({
      slot: slotNum++,
      focusType: "same_score_different_cause",
      nodeId: majorDivergence.groupId,
      targetSubqs: dataset.rubricSubquestions.map((q) => q.id),
      instruction: `必须明确写出两亚型的完整跨小问得分画像（${majorDivergence.subgroups[0]?.subqScoreProfile ?? ""} vs ${majorDivergence.subgroups[1]?.subqScoreProfile ?? ""}），并针对两类学生各自的真实失分小问设计差异化干预！`
    });
  }
  const seenSubqInSlots = new Set<string>();
  for (const cl of graph.mechanismClusters.filter((c) => c.family !== "non_error_or_abstain")) {
    if (slots.length >= 4) break;
    if (seenSubqInSlots.has(cl.subquestionId) && slots.length >= 3) continue;
    seenSubqInSlots.add(cl.subquestionId);
    slots.push({
      slot: slotNum++,
      focusType: "surface_vs_deep_mechanism",
      nodeId: cl.clusterId,
      targetSubqs: [cl.subquestionId],
      instruction: `剖析第(${cl.subquestionId})问「${cl.stepTitle}」的「${cl.mechanismLabelZh}」（${cl.count}/${cl.denominator}人），严格区分表面执行失误与深层建模缺陷。`
    });
  }
  if (graph.ceilingBottlenecks[0] && slots.length < 6) {
    const b = graph.ceilingBottlenecks[0];
    slots.push({
      slot: slotNum++,
      focusType: "high_scorer_ceiling",
      nodeId: b.bottleneckId,
      targetSubqs: [b.subquestionId],
      instruction: `剖析高分段在「${b.stepTitle}」的隐性失分短板（${b.dominantMechanismLabelZh}）。`
    });
  }
  if (graph.spuriousCorrelationWarnings[0] && slots.length < 6) {
    const sp = graph.spuriousCorrelationWarnings[0];
    slots.push({
      slot: slotNum++,
      focusType: "prerequisite_or_cofailure",
      nodeId: sp.edgeId,
      targetSubqs: dataset.rubricSubquestions.slice(0, 2).map((q) => q.id),
      instruction: `揭示「${sp.nodeALabel}」与「${sp.nodeBLabel}」的统计独立/虚假相关边界（列联表 ${sp.nBothFail}/${sp.nAFailBPass}/${sp.nAPassBFail}/${sp.nBothPass}，phi=${sp.phiCoefficient}，p=${sp.fisherPValue}），严禁因果化。`
    });
  } else if (graph.coFailureEdges[0] && slots.length < 6) {
    const e = graph.coFailureEdges[0];
    slots.push({
      slot: slotNum++,
      focusType: "prerequisite_or_cofailure",
      nodeId: e.edgeId,
      targetSubqs: dataset.rubricSubquestions.slice(0, 2).map((q) => q.id),
      instruction: `剖析「${e.nodeALabel}」与「${e.nodeBLabel}」的跨问/跨步关联边界（严守统计显著性与因果层级）。`
    });
  }

  const rubricPhysicsTerms = [
    ...new Set([
      ...dataset.rubricSubquestions.map((q) => q.title),
      ...dataset.rubricSteps.map((s) => s.pointTitle)
    ])
  ].slice(0, 12);

  return {
    primaryHookSubqId,
    hookFocusDirective: isDominantSameScore
      ? `优先以「同分异因互补失分」（${majorDivergence!.scoreBandLabel}）作为前 5 分钟切入主线，同时聚焦核心失分问第(${primaryHookSubqId})问。`
      : `前 5 分钟切入点固定锚定失分权重最高的第(${primaryHookSubqId})问（${rankedSubqs[0]?.title ?? ""}），确保同类班级诊断焦点稳定一致。`,
    canonicalFindingSlots: slots,
    rubricPhysicsTerms
  };
}

function buildStage4PromptDigest(
  dataset: NormalizedCohortDataset,
  graph: Stage3CognitiveGraph
): Record<string, unknown> {
  return {
    examMeta: {
      templateId: dataset.templateId,
      templateTitle: dataset.templateTitle,
      questionType: dataset.questionType,
      subject: dataset.subject,
      totalScore: dataset.totalScore,
      sampleCount: dataset.sampleCount,
      questionText: dataset.questionText.slice(0, 1200),
      referenceText: dataset.referenceText.slice(0, 800)
    },
    canonicalSynthesisPlan: buildCanonicalSynthesisPlan(dataset, graph),
    epistemicProfile: graph.epistemicProfile,
    subquestionSummaries: graph.subquestionSummaries,
    topMechanismClusters: graph.mechanismClusters.slice(0, 10).map((c) => ({
      nodeId: c.clusterId,
      subquestionId: c.subquestionId,
      subquestionTitle: c.subquestionTitle,
      stepId: c.stepId,
      stepTitle: c.stepTitle,
      family: c.family,
      mechanism: c.mechanism,
      mechanismLabelZh: c.mechanismLabelZh,
      count: c.count,
      denominator: c.denominator,
      ratePct: `${(c.rate * 100).toFixed(1)}%`,
      totalPointsLost: c.totalPointsLost,
      shareOfTotalLostPointsPct: `${(c.shareOfTotalLostPoints * 100).toFixed(1)}%`,
      meanConfidence: c.meanConfidence,
      sampleStudentCodes: c.affectedStudentCodes.slice(0, 6),
      representativeExamples: c.representativeExamples.slice(0, 3)
    })),
    sameScoreDivergences: graph.sameScoreDivergences.map((g) => ({
      nodeId: g.groupId,
      scoreBandLabel: g.scoreBandLabel,
      totalStudentsInBand: g.totalStudentsInBand,
      vectorDivergenceScore: g.vectorDivergenceScore,
      mechanismJaccardDistance: g.mechanismJaccardDistance,
      pedagogicalImplication: g.pedagogicalImplication,
      subgroups: g.subgroups.map((s) => ({
        subgroupLabel: s.subgroupLabel,
        studentCount: s.studentCount,
        subqScoreProfile: s.subqScoreProfile,
        sampleStudentCodes: s.studentCodes.slice(0, 6),
        dominantFailedSteps: s.dominantFailedSteps,
        dominantMechanisms: s.dominantMechanisms,
        sampleAnchor: s.sampleAnchor
      }))
    })),
    coFailureEdges: graph.coFailureEdges.slice(0, 5).map((e) => ({
      nodeId: e.edgeId,
      nodeALabel: e.nodeALabel,
      nodeBLabel: e.nodeBLabel,
      nTotal: e.nTotal,
      nBothFail: e.nBothFail,
      nAFailBPass: e.nAFailBPass,
      nAPassBFail: e.nAPassBFail,
      nBothPass: e.nBothPass,
      pFailBGivenFailA: e.pFailBGivenFailA,
      pFailBGivenPassA: e.pFailBGivenPassA,
      lift: e.lift,
      phiCoefficient: e.phiCoefficient,
      fisherPValue: e.fisherPValue,
      explicitPropagationCount: e.explicitPropagationCount,
      relationType: e.relationType,
      cautionNote: e.cautionNote,
      sampleBothStudentCodes: e.affectedBothStudentCodes.slice(0, 6)
    })),
    spuriousCorrelationWarnings: graph.spuriousCorrelationWarnings.map((e) => ({
      nodeId: e.edgeId,
      nodeALabel: e.nodeALabel,
      nodeBLabel: e.nodeBLabel,
      nTotal: e.nTotal,
      nBothFail: e.nBothFail,
      nAFailBPass: e.nAFailBPass,
      nAPassBFail: e.nAPassBFail,
      nBothPass: e.nBothPass,
      lift: e.lift,
      phiCoefficient: e.phiCoefficient,
      fisherPValue: e.fisherPValue,
      cautionNote: e.cautionNote
    })),
    ceilingBottlenecks: graph.ceilingBottlenecks.slice(0, 3).map((b) => ({
      nodeId: b.bottleneckId,
      highScorerDefinition: b.highScorerDefinition,
      subquestionId: b.subquestionId,
      stepId: b.stepId,
      stepTitle: b.stepTitle,
      dominantFamily: b.dominantFamily,
      dominantMechanism: b.dominantMechanism,
      dominantMechanismLabelZh: b.dominantMechanismLabelZh,
      highScorerAffectedCount: b.highScorerAffectedCount,
      highScorerAffectedRate: b.highScorerAffectedRate,
      pointsLostAmongHighScorers: b.pointsLostAmongHighScorers,
      sampleStudentCodes: b.affectedStudentCodes.slice(0, 6),
      representativeQuotes: b.representativeQuotes.slice(0, 2)
    })),
    highLeverageTargets: graph.highLeverageTargets.slice(0, 3).map((t) => ({
      nodeId: t.targetId,
      lowScorerDefinition: t.lowScorerDefinition,
      subquestionId: t.subquestionId,
      stepId: t.stepId,
      stepTitle: t.stepTitle,
      stepMaxScore: t.stepMaxScore,
      lowScorerMasteryRate: t.lowScorerMasteryRate,
      overallMasteryRate: t.overallMasteryRate,
      dominantMechanism: t.dominantMechanism,
      dominantMechanismLabelZh: t.dominantMechanismLabelZh,
      leverageIndex: t.leverageIndex,
      potentialMeanGainIfFixed: t.potentialMeanGainIfFixed,
      sampleStudentCodes: t.affectedStudentCodes.slice(0, 6),
      representativeQuotes: t.representativeQuotes.slice(0, 2)
    })),
    strategyDivergences: graph.strategyDivergences.slice(0, 3),
    insufficientEvidenceCases: graph.insufficientEvidenceCases.slice(0, 8)
  };
}

/**
 * Hydrates full exact `affectedRecordIds`, `affectedStudentCodes`, `affectedCount`, and `denominator`
 * deterministically from Stage 3 graph node IDs (`MC-01`, `SSDC-01`, `CF-01`, `CEIL-01`, `LEV-01`),
 * eliminating LLM counting errors and avoiding token bloat on large N=300+ cohorts.
 */
function hydrateFindingMembersFromGraph(
  draft: z.infer<typeof synthesisOutputSchema>,
  dataset: NormalizedCohortDataset,
  graph: Stage3CognitiveGraph
): z.infer<typeof synthesisOutputSchema> {
  const scriptById = new Map(dataset.scripts.map((s) => [s.recordId, s]));
  const nodeLookup = new Map<string, { recordIds: string[]; denominator: number }>();

  for (const c of graph.mechanismClusters) {
    nodeLookup.set(c.clusterId, { recordIds: c.affectedRecordIds, denominator: c.denominator });
  }
  for (const g of graph.sameScoreDivergences) {
    const ids = [...new Set(g.subgroups.flatMap((s) => s.recordIds))];
    nodeLookup.set(g.groupId, { recordIds: ids, denominator: dataset.sampleCount });
  }
  for (const e of [...graph.coFailureEdges, ...graph.spuriousCorrelationWarnings]) {
    nodeLookup.set(e.edgeId, { recordIds: e.affectedBothRecordIds, denominator: e.nTotal });
  }
  for (const b of graph.ceilingBottlenecks) {
    nodeLookup.set(b.bottleneckId, { recordIds: b.affectedRecordIds, denominator: b.highScorerCount });
  }
  for (const t of graph.highLeverageTargets) {
    nodeLookup.set(t.targetId, { recordIds: t.affectedRecordIds, denominator: t.lowScorerCount });
  }

  return {
    ...draft,
    findings: draft.findings.map((f) => {
      const hydratedSet = new Set<string>();
      let hydratedDenom = 0;
      for (const nid of f.sourceGraphNodeIds ?? []) {
        const hit = nodeLookup.get(nid);
        if (hit) {
          for (const rid of hit.recordIds) {
            if (scriptById.has(rid)) hydratedSet.add(rid);
          }
          hydratedDenom = Math.max(hydratedDenom, hit.denominator);
        }
      }
      // Fallback: match by (subquestionId + mechanism) if LLM omitted sourceGraphNodeIds
      if (hydratedSet.size === 0) {
        const matched = graph.mechanismClusters.filter(
          (c) => f.subquestionIds.includes(c.subquestionId) && f.mechanisms.includes(c.mechanism)
        );
        for (const c of matched) {
          for (const rid of c.affectedRecordIds) {
            if (scriptById.has(rid)) hydratedSet.add(rid);
          }
          hydratedDenom = Math.max(hydratedDenom, c.denominator);
        }
      }
      const resolvedAnchors = f.evidenceAnchors.map((a) => {
        if (a.recordId && scriptById.has(a.recordId)) return a;
        const normCode = a.studentCode.startsWith("样本") ? a.studentCode : `样本 ${a.studentCode}`;
        const matchedSc = dataset.scripts.find((s) => s.studentCode === a.studentCode || s.studentCode === normCode);
        return matchedSc ? { ...a, recordId: matchedSc.recordId, studentCode: matchedSc.studentCode } : a;
      });
      if (hydratedSet.size > 0) {
        const recordIds = [...hydratedSet];
        const studentCodes = recordIds.map((rid) => scriptById.get(rid)!.studentCode);
        return {
          ...f,
          affectedRecordIds: recordIds,
          affectedStudentCodes: studentCodes,
          affectedCount: recordIds.length,
          denominator: Math.min(dataset.sampleCount, Math.max(recordIds.length, hydratedDenom)),
          evidenceAnchors: resolvedAnchors
        };
      }
      return { ...f, evidenceAnchors: resolvedAnchors };
    })
  };
}

// ============================================================================
// Deterministic Claim-to-Evidence Verification Gate
// ============================================================================

function collectAllProseFields(draft: z.infer<typeof synthesisOutputSchema>): Array<{ location: string; text: string }> {
  const out: Array<{ location: string; text: string }> = [
    { location: "executiveSummary", text: draft.executiveSummary },
    { location: "surfaceVsDeepSummary", text: draft.surfaceVsDeepSummary }
  ];
  draft.findings.forEach((f, idx) => {
    out.push({ location: `findings[${idx}].title`, text: f.title });
    out.push({ location: `findings[${idx}].claimStatement`, text: f.claimStatement });
    out.push({ location: `findings[${idx}].evidenceSupport`, text: f.evidenceSupport });
    out.push({ location: `findings[${idx}].falsificationOrLimitation`, text: f.falsificationOrLimitation });
    f.evidenceAnchors.forEach((a, aIdx) => {
      out.push({ location: `findings[${idx}].evidenceAnchors[${aIdx}].annotation`, text: a.annotation });
    });
  });
  const pb = draft.teachingPlaybook;
  out.push({ location: "teachingPlaybook.firstFiveMinutesHook.openingQuestion", text: pb.firstFiveMinutesHook.openingQuestion });
  out.push({ location: "teachingPlaybook.firstFiveMinutesHook.teacherPivotScript", text: pb.firstFiveMinutesHook.teacherPivotScript });
  pb.lectureSequence.forEach((s, idx) => {
    out.push({ location: `teachingPlaybook.lectureSequence[${idx}].title`, text: s.title });
    out.push({ location: `teachingPlaybook.lectureSequence[${idx}].classroomAction`, text: s.classroomAction });
    out.push({ location: `teachingPlaybook.lectureSequence[${idx}].probingQuestion`, text: s.probingQuestion });
  });
  pb.mechanismStratifiedDrills.forEach((d, idx) => {
    out.push({ location: `teachingPlaybook.mechanismStratifiedDrills[${idx}].targetCohortDescription`, text: d.targetCohortDescription });
    out.push({ location: `teachingPlaybook.mechanismStratifiedDrills[${idx}].diagnosticContrastNote`, text: d.diagnosticContrastNote });
    d.verificationCheckpoints.forEach((c, cIdx) => {
      out.push({ location: `teachingPlaybook.mechanismStratifiedDrills[${idx}].verificationCheckpoints[${cIdx}]`, text: c });
    });
  });
  draft.epistemicLimitations.forEach((lim, idx) => {
    out.push({ location: `epistemicLimitations[${idx}]`, text: lim });
  });
  return out;
}

export function auditDraftAgainstGraph(
  draft: z.infer<typeof synthesisOutputSchema>,
  dataset: NormalizedCohortDataset,
  graph: Stage3CognitiveGraph
): {
  violations: GateViolation[];
  fluffHits: string[];
  overInferenceHits: string[];
  spuriousCausalHits: string[];
  entityGroundingRate: number;
  quoteGroundingRate: number;
  numericGroundingRate: number;
} {
  const violations: GateViolation[] = [];
  const fluffHits: string[] = [];
  const overInferenceHits: string[] = [];
  const spuriousCausalHits: string[] = [];

  const scriptByRecordId = new Map(dataset.scripts.map((s) => [s.recordId, s]));
  const scriptByCode = new Map(dataset.scripts.map((s) => [s.studentCode, s]));
  const validSubqIds = new Set(dataset.rubricSubquestions.map((q) => q.id));

  let totalEntityRefs = 0;
  let validEntityRefs = 0;
  let totalQuotes = 0;
  let validQuotes = 0;
  let totalNumericChecks = 0;
  let validNumericChecks = 0;

  // 1. Findings entity, count, quote, and causality verification
  draft.findings.forEach((f, idx) => {
    const loc = `findings[${idx}](${f.findingId})`;

    // Check recordIds & studentCodes
    const uniqueRecs = new Set(f.affectedRecordIds);
    for (const rid of f.affectedRecordIds) {
      totalEntityRefs += 1;
      if (scriptByRecordId.has(rid)) validEntityRefs += 1;
      else {
        violations.push({
          code: "UNKNOWN_RECORD_ID",
          severity: "error",
          location: loc,
          detail: `引用了不存在的 recordId: ${rid}`,
          autoRepaired: false
        });
      }
    }
    for (const code of f.affectedStudentCodes) {
      totalEntityRefs += 1;
      if (scriptByCode.has(code)) validEntityRefs += 1;
      else {
        violations.push({
          code: "UNKNOWN_STUDENT_CODE",
          severity: "error",
          location: loc,
          detail: `引用了不存在的匿名样本编号: ${code}`,
          autoRepaired: false
        });
      }
    }

    // Check count consistency
    totalNumericChecks += 1;
    if (f.affectedRecordIds.length > 0 && f.affectedCount !== uniqueRecs.size) {
      violations.push({
        code: "COUNT_MISMATCH",
        severity: "error",
        location: loc,
        detail: `affectedCount=${f.affectedCount} 与唯一 affectedRecordIds 数量 ${uniqueRecs.size} 不一致`,
        autoRepaired: false
      });
    } else if (f.affectedCount > f.denominator || f.denominator > dataset.sampleCount) {
      violations.push({
        code: "COUNT_MISMATCH",
        severity: "error",
        location: loc,
        detail: `人数口径越界: ${f.affectedCount}/${f.denominator}（全批样本量 ${dataset.sampleCount}）`,
        autoRepaired: false
      });
    } else {
      validNumericChecks += 1;
    }

    // Check anchors
    for (const [aIdx, anchor] of f.evidenceAnchors.entries()) {
      totalEntityRefs += 2;
      const scById = scriptByRecordId.get(anchor.recordId);
      const scByCode = scriptByCode.get(anchor.studentCode);
      if (scById) validEntityRefs += 1;
      else {
        violations.push({
          code: "UNKNOWN_RECORD_ID",
          severity: "error",
          location: `${loc}.evidenceAnchors[${aIdx}]`,
          detail: `锚点引用了不存在的 recordId: ${anchor.recordId}`,
          autoRepaired: false
        });
      }
      if (scByCode && (!scById || scByCode.recordId === scById.recordId)) validEntityRefs += 1;
      else {
        violations.push({
          code: "UNKNOWN_STUDENT_CODE",
          severity: "error",
          location: `${loc}.evidenceAnchors[${aIdx}]`,
          detail: `锚点 studentCode(${anchor.studentCode}) 与 recordId(${anchor.recordId}) 不存在或不匹配`,
          autoRepaired: false
        });
      }

      totalQuotes += 1;
      const targetSc = scById ?? scByCode;
      const sq = targetSc?.subquestions.find((q) => q.subquestionId === anchor.subquestionId);
      const quoteOk = Boolean(
        sq
        && (
          (sq.isPureBlank && /空白|未动笔|未作答/.test(anchor.quote))
          || (sq.evidenceSufficiency === "noisy_or_uncertain" && /模糊|残缺|存疑|待复核/.test(anchor.quote))
          || verifyQuoteGrounded(anchor.quote, sq.authenticWorkCorpus)
        )
      );
      if (quoteOk) {
        validQuotes += 1;
      } else {
        violations.push({
          code: "UNGROUNDED_QUOTE",
          severity: "error",
          location: `${loc}.evidenceAnchors[${aIdx}]`,
          detail: `引文「${anchor.quote.slice(0, 60)}」未在 ${anchor.studentCode} 第(${anchor.subquestionId})问真实卷面语料中核实`,
          autoRepaired: false
        });
      }
    }

    // Check causality discipline
    if (f.causalClaimLevel === "verified_propagation") {
      const hasVerifiedProp = graph.coFailureEdges.some((e) => e.relationType === "explicit_propagation");
      if (!hasVerifiedProp) {
        spuriousCausalHits.push(`${loc}:causalClaimLevel=verified_propagation`);
        violations.push({
          code: "SPURIOUS_CAUSAL_OVERCLAIM",
          severity: "error",
          location: loc,
          detail: "图谱中无显式跨问代入传导证据，禁止标注 causalClaimLevel=verified_propagation",
          autoRepaired: false
        });
      }
    }

    // Check small-sample causalClaimLevel
    if (graph.epistemicProfile.scopeTier === "micro_case_study") {
      if (f.causalClaimLevel === "statistical_prerequisite") {
        overInferenceHits.push(`${loc}:statistical_prerequisite_in_micro_sample`);
        violations.push({
          code: "SMALL_SAMPLE_OVERINFERENCE",
          severity: "error",
          location: loc,
          detail: `样本量仅 ${dataset.sampleCount} 份，禁止标注 statistical_prerequisite`,
          autoRepaired: false
        });
      }
    }

    // Check valid subquestionIds
    for (const sid of f.subquestionIds) {
      if (!validSubqIds.has(sid)) {
        violations.push({
          code: "UNKNOWN_RECORD_ID",
          severity: "warning",
          location: loc,
          detail: `未知小问编号 ${sid}`,
          autoRepaired: false
        });
      }
    }
  });

  // Check sample codes cited in teachingPlaybook
  for (const code of draft.teachingPlaybook.firstFiveMinutesHook.contrastSampleCodes) {
    totalEntityRefs += 1;
    if (scriptByCode.has(code)) validEntityRefs += 1;
    else {
      violations.push({
        code: "UNKNOWN_STUDENT_CODE",
        severity: "error",
        location: "teachingPlaybook.firstFiveMinutesHook.contrastSampleCodes",
        detail: `讲评对比引用了不存在的样本编号: ${code}`,
        autoRepaired: false
      });
    }
  }
  draft.teachingPlaybook.lectureSequence.forEach((step, idx) => {
    for (const code of step.samplePairCodes) {
      totalEntityRefs += 1;
      if (scriptByCode.has(code)) validEntityRefs += 1;
      else {
        violations.push({
          code: "UNKNOWN_STUDENT_CODE",
          severity: "error",
          location: `teachingPlaybook.lectureSequence[${idx}].samplePairCodes`,
          detail: `讲评环节引用了不存在的样本编号: ${code}`,
          autoRepaired: false
        });
      }
    }
  });
  draft.teachingPlaybook.mechanismStratifiedDrills.forEach((drill, idx) => {
    for (const code of drill.targetStudentCodes) {
      totalEntityRefs += 1;
      if (scriptByCode.has(code)) validEntityRefs += 1;
      else {
        violations.push({
          code: "UNKNOWN_STUDENT_CODE",
          severity: "error",
          location: `teachingPlaybook.mechanismStratifiedDrills[${idx}].targetStudentCodes`,
          detail: `分层变式引用了不存在的样本编号: ${code}`,
          autoRepaired: false
        });
      }
    }
  });

  // 2. Prose checks: fluff, small-sample over-inference, spurious causality
  const proseFields = collectAllProseFields(draft);
  for (const { location, text } of proseFields) {
    for (const pat of PEDAGOGICAL_FLUFF_PATTERNS) {
      const m = text.match(pat.regex);
      if (m) {
        fluffHits.push(`${pat.label}@${location}`);
        violations.push({
          code: "FLUFF_PHRASE",
          severity: "error",
          location,
          detail: `命中空泛教学套话「${m[0]}」`,
          autoRepaired: false
        });
      }
    }
    if (graph.epistemicProfile.scopeTier === "micro_case_study") {
      // Allow inside explicit negation like "不可外推为全班普遍规律"
      const sanitizedNegations = text.replace(/(?:严禁|不可|不能|切忌|非|并不|并未|无法)[^，。；！？]{0,12}(?:全班普遍|普遍存在|普遍现象|群体规律|大面积|班级共性|大多数同学|广泛存在)/g, "");
      for (const pat of SMALL_SAMPLE_OVERINFERENCE_PATTERNS) {
        const m = sanitizedNegations.match(pat.regex);
        if (m) {
          overInferenceHits.push(`${pat.label}@${location}`);
          violations.push({
            code: "SMALL_SAMPLE_OVERINFERENCE",
            severity: "error",
            location,
            detail: `微样本（N=${dataset.sampleCount}）中出现超样本外推措辞「${m[0]}」`,
            autoRepaired: false
          });
        }
      }
    }
    if (!graph.coFailureEdges.some((e) => e.relationType === "explicit_propagation")) {
      const sanitizedNeg = text.replace(/(?:严禁|不可|不能|并非|无|不代表|不能推断)[^，。；！？]{0,12}(?:必然导致|直接造成|根本原因|确定因果)/g, "");
      for (const pat of SPURIOUS_CAUSAL_PATTERNS) {
        const m = sanitizedNeg.match(pat.regex);
        if (m) {
          spuriousCausalHits.push(`${pat.label}@${location}`);
          violations.push({
            code: "SPURIOUS_CAUSAL_OVERCLAIM",
            severity: "error",
            location,
            detail: `无显式传导证据时出现强因果断言「${m[0]}」`,
            autoRepaired: false
          });
        }
      }
    }
  }

  // 3. Check abstention disclosure when insufficientEvidenceCases > 0
  if (graph.insufficientEvidenceCases.length > 0) {
    const limText = draft.epistemicLimitations.join(" ");
    if (!/(?:证据不足|弃权|模糊|涂改|识别|拒绝脑补|未作推测|存疑)/.test(limText)) {
      violations.push({
        code: "MISSING_ABSTENTION_NOTE",
        severity: "warning",
        location: "epistemicLimitations",
        detail: `存在 ${graph.insufficientEvidenceCases.length} 例证据不足/噪声样本，但 epistemicLimitations 未明确披露弃权情况`,
        autoRepaired: false
      });
    }
  }

  return {
    violations,
    fluffHits,
    overInferenceHits,
    spuriousCausalHits,
    entityGroundingRate: totalEntityRefs > 0 ? Math.round((validEntityRefs / totalEntityRefs) * 10000) / 10000 : 1,
    quoteGroundingRate: totalQuotes > 0 ? Math.round((validQuotes / totalQuotes) * 10000) / 10000 : 1,
    numericGroundingRate: totalNumericChecks > 0 ? Math.round((validNumericChecks / totalNumericChecks) * 10000) / 10000 : 1
  };
}

/**
 * Deterministic hard-floor reconciliation after LLM repair so ZERO invalid recordId/code/count/quote
 * or fluff phrase can slip past the gate.
 */
function deterministicEnforceGate(
  draft: z.infer<typeof synthesisOutputSchema>,
  dataset: NormalizedCohortDataset,
  graph: Stage3CognitiveGraph
): z.infer<typeof synthesisOutputSchema> {
  const scriptByRecordId = new Map(dataset.scripts.map((s) => [s.recordId, s]));
  const scriptByCode = new Map(dataset.scripts.map((s) => [s.studentCode, s]));
  const validSubqIds = new Set(dataset.rubricSubquestions.map((q) => q.id));
  const fallbackScript = dataset.scripts[0];

  const stripFluff = (text: string): string => {
    let out = text;
    const replacements: Array<[RegExp, string]> = [
      [/加强(?:相关|针对性|课后|日常|专项|题目|习题)?练习/g, "针对该错误步骤完成同构变式对照拆解"],
      [/(?:注意|认真|仔细|细致|强化)(?:读题|审题)/g, "逐条圈画题干显性物理约束条件"],
      [/(?:夯实|巩固|打牢|强化)(?:学科)?基础(?:知识)?/g, "重建核心物理量定义与适用条件边界"],
      [/提高计算(?:准确性|能力|准确率|水平)/g, "在联立消元前增设符号量纲与数值可行性核查步骤"],
      [/举一反三/g, "完成同构情境与边界变式迁移检验"],
      [/查漏补缺/g, "逐项对照失分步骤清单定位盲区"],
      [/多做(?:同类|相关|类似)?(?:练习|题目|习题)/g, "按错因机制分型演练对应变式题"],
      [/细心计算/g, "分步校验代数代入与有效数字规范"],
      [/(?:避免|克服|杜绝)(?:粗心|马虎|大意|今后类似错误|类似错误)|(?:粗心大意|马虎大意|不够细心|不够认真)/g, "建立关键符号、正负号与单位换算末步核验动作"],
      [/(?:理解不够透彻|掌握不够牢固|掌握不牢|运用不够熟练|有待进一步提高|有待加强)/g, "核心物理前提与边界条件尚未在列式中落实"],
      [/(?:培养|提升|增强|锻炼)(?:学生的)?(?:物理思维|逻辑思维|分析问题|综合运用|解题|审题)(?:与解决问题的)?能力/g, "建立“受力/过程分段—临界检验—量纲核验”可执行步骤链"],
      [/(?:养成(?:良好|仔细|认真)(?:的)?|端正)(?:解题|做题|答题|审题|检查|计算|学习)(?:习惯|态度)/g, "固化“列条件—判适用—验量纲”三步检核动作"],
      [/(?:加强|强化)(?:综合|专项|基础|针对性)?(?:训练|辅导|巩固|指导|讲解)/g, "开展针对该具体失分机制的分层变式微练"],
      [/(?:及时复习|课后复习|温故知新|总结反思|整理错题本)/g, "对照原卷错式逐项完成同构变式纠偏"],
      [/物理建模与代数计算错误|综合应用能力不足|知识点掌握不全面|解题规范性欠缺/g, "物理规律建模失配或联立消元步骤受阻"],
      [/融会贯通/g, "打通相邻过程状态衔接方程"],
      [/平时多(?:练|做|刷)/g, "按错因类型完成靶向变式对照"],
      [/做到(?:审题清晰|不丢分|少丢分|规范作答)/g, "按采分步骤显式写出核心方程与边界检验"]
    ];
    for (const [re, rep] of replacements) {
      out = out.replace(re, rep);
    }
    for (const [re, rep] of INTERNAL_JARGON_CLEANUP_RE) {
      out = out.replace(re, rep);
    }
    if (graph.epistemicProfile.scopeTier === "micro_case_study") {
      const n = dataset.sampleCount;
      const scopeReps: Array<[RegExp, string]> = [
        [/全班普遍/g, `在本次抽样的 ${n} 份样本中`],
        [/普遍存在/g, `在当前 ${n} 份抽样样本中可见`],
        [/普遍现象/g, `本次 ${n} 份抽样中的局部现象`],
        [/(?:典型的)?群体(?:共性)?规律/g, `本次 ${n} 份抽样中的个案特征（尚不足以外推为群体规律）`],
        [/大面积(?:出现|失分|薄弱|存在)/g, `在本次 ${n} 份样本中有多份出现`],
        [/班级(?:普遍)?共性/g, `当前 ${n} 份抽样样本的局部共见特征`],
        [/大多数(?:同学|学生)/g, `本次抽样样本中的多数卷面`],
        [/广泛存在/g, `在当前抽样卷面中出现`]
      ];
      // Protect explicit negations first
      const protectedSegs: string[] = [];
      out = out.replace(/(?:严禁|不可|不能|切忌|非|并不|并未|无法)[^，。；！？]{0,14}(?:全班普遍|普遍存在|普遍现象|群体规律|大面积|班级共性|大多数同学|广泛存在)/g, (m) => {
        const idx = protectedSegs.push(m) - 1;
        return `\uE400${idx}\uE401`;
      });
      for (const [re, rep] of scopeReps) {
        out = out.replace(re, rep);
      }
      out = out.replace(/\uE400(\d+)\uE401/g, (_m, i) => protectedSegs[Number(i)] ?? "");
    }
    if (!graph.coFailureEdges.some((e) => e.relationType === "explicit_propagation")) {
      out = out
        .replace(/必然导致/g, "常伴随出现")
        .replace(/直接造成(?:后续|后问|下一问)/g, "与后问失分呈伴随共现（暂无逐卷代入因果证据）")
        .replace(/根本原因(?:直接)?引发/g, "与后项失分存在统计关联");
    }
    return sanitizeAnalyticsProse(out);
  };

  const hasExplicitProp = graph.coFailureEdges.some((e) => e.relationType === "explicit_propagation");

  const fixedFindings = draft.findings.map((f) => {
    // Reconcile affectedRecordIds & affectedStudentCodes strictly against Stage 1
    const cleanRecIds: string[] = [];
    const seenRec = new Set<string>();
    for (const rid of f.affectedRecordIds) {
      if (scriptByRecordId.has(rid) && !seenRec.has(rid)) {
        seenRec.add(rid);
        cleanRecIds.push(rid);
      }
    }
    for (const code of f.affectedStudentCodes) {
      const sc = scriptByCode.get(code);
      if (sc && !seenRec.has(sc.recordId)) {
        seenRec.add(sc.recordId);
        cleanRecIds.push(sc.recordId);
      }
    }

    const fixedAnchors = f.evidenceAnchors
      .map((anchor) => {
        const sc = scriptByRecordId.get(anchor.recordId) ?? scriptByCode.get(anchor.studentCode);
        if (!sc) return null;
        const subqId = validSubqIds.has(anchor.subquestionId)
          ? anchor.subquestionId
          : (sc.subquestions[0]?.subquestionId ?? dataset.rubricSubquestions[0]!.id);
        const sq = sc.subquestions.find((q) => q.subquestionId === subqId);
        let quote = anchor.quote;
        if (sq) {
          const ok =
            (sq.isPureBlank && /空白|未动笔|未作答/.test(quote))
            || (sq.evidenceSufficiency === "noisy_or_uncertain" && /模糊|残缺|存疑|待复核/.test(quote))
            || verifyQuoteGrounded(quote, sq.authenticWorkCorpus);
          if (!ok) {
            quote = sq.isPureBlank
              ? "未作答"
              : sq.evidenceSufficiency === "noisy_or_uncertain"
                ? (sq.studentFinalAnswer || sq.transcriptLines[0]?.text || "未作答")
                : (sq.steps.find((s) => !s.mastered && s.evidenceQuote)?.evidenceQuote
                  || sq.transcriptLines.find((l) => l.layer === "active")?.text
                  || sq.studentFinalAnswer
                  || "未作答");
          }
        }
        return {
          ...anchor,
          recordId: sc.recordId,
          studentCode: sc.studentCode,
          subquestionId: subqId,
          quote,
          annotation: stripFluff(anchor.annotation)
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    if (fixedAnchors.length === 0 && fallbackScript) {
      const sq = fallbackScript.subquestions.find((q) => q.lostPoints > 0) ?? fallbackScript.subquestions[0]!;
      const isFullSq = sq.maxScore > 0 && sq.score >= sq.maxScore - 1e-6;
      fixedAnchors.push({
        recordId: fallbackScript.recordId,
        studentCode: fallbackScript.studentCode,
        subquestionId: sq.subquestionId,
        quote: sq.studentFinalAnswer || sq.transcriptLines[0]?.text || (isFullSq ? sq.subquestionTitle : "未作答"),
        role: isFullSq ? "exemplar" : "primary_error",
        annotation: isFullSq ? "该生在该小问获得满分（无失分）" : "该生在对应步骤出现失分"
      });
    }

    // Ensure every primary_error anchor's recordId is accounted for if cleanRecIds was empty
    if (cleanRecIds.length === 0) {
      for (const a of fixedAnchors) {
        if (!seenRec.has(a.recordId)) {
          seenRec.add(a.recordId);
          cleanRecIds.push(a.recordId);
        }
      }
    }

    const cleanCodes = cleanRecIds.map((id) => scriptByRecordId.get(id)!.studentCode);
    const validSubqs = f.subquestionIds.filter((id) => validSubqIds.has(id));
    const denominator = Math.min(dataset.sampleCount, Math.max(cleanRecIds.length, f.denominator));

    let causalClaimLevel = f.causalClaimLevel;
    if (causalClaimLevel === "verified_propagation" && !hasExplicitProp) {
      causalClaimLevel = "correlational_only";
    }
    if (graph.epistemicProfile.scopeTier === "micro_case_study" && causalClaimLevel === "statistical_prerequisite") {
      causalClaimLevel = "case_observation";
    }

    let category = f.category;
    if (category === "same_score_different_cause" && graph.sameScoreDivergences.length === 0) {
      category = "prerequisite_or_cofailure";
    }

    return {
      ...f,
      category,
      title: stripFluff(f.title),
      subquestionIds: validSubqs.length > 0 ? validSubqs : [dataset.rubricSubquestions[0]!.id],
      claimStatement: stripFluff(f.claimStatement),
      evidenceSupport: stripFluff(f.evidenceSupport),
      affectedCount: cleanRecIds.length,
      denominator,
      affectedRecordIds: cleanRecIds,
      affectedStudentCodes: cleanCodes,
      causalClaimLevel,
      falsificationOrLimitation: stripFluff(f.falsificationOrLimitation),
      evidenceAnchors: fixedAnchors
    };
  });

  const filterValidCodes = (codes: string[]): string[] => {
    const kept = [...new Set(codes.filter((c) => scriptByCode.has(c)))];
    if (kept.length > 0) return kept;
    return fallbackScript ? [fallbackScript.studentCode] : [];
  };

  const limitations = draft.epistemicLimitations.map(stripFluff);
  if (graph.epistemicProfile.scopeTier === "micro_case_study" && !limitations.some((l) => /抽样|样本|外推/.test(l))) {
    limitations.unshift(graph.epistemicProfile.mandatoryScopeDisclaimer);
  }
  if (graph.insufficientEvidenceCases.length > 0 && !limitations.some((l) => /证据不足|弃权|模糊|涂改/.test(l))) {
    const sampleList = graph.insufficientEvidenceCases.slice(0, 5).map((c) => `${c.studentCode}(第${c.subquestionId}问)`).join("、");
    limitations.push(`共有 ${graph.insufficientEvidenceCases.length} 处失分记录因卷面模糊/涂改/识别风险触发反幻觉弃权（如 ${sampleList}），未对其推测错误心智模型。`);
  }

  return {
    executiveSummary: stripFluff(draft.executiveSummary),
    surfaceVsDeepSummary: stripFluff(draft.surfaceVsDeepSummary),
    findings: fixedFindings,
    teachingPlaybook: {
      firstFiveMinutesHook: {
        ...draft.teachingPlaybook.firstFiveMinutesHook,
        targetSubquestionId: validSubqIds.has(draft.teachingPlaybook.firstFiveMinutesHook.targetSubquestionId)
          ? draft.teachingPlaybook.firstFiveMinutesHook.targetSubquestionId
          : dataset.rubricSubquestions[0]!.id,
        openingQuestion: stripFluff(draft.teachingPlaybook.firstFiveMinutesHook.openingQuestion),
        boardContrastEquationsLatex: normalizeBoardContrastLatex(draft.teachingPlaybook.firstFiveMinutesHook.boardContrastEquationsLatex)
          || draft.teachingPlaybook.firstFiveMinutesHook.boardContrastEquationsLatex,
        contrastSampleCodes: filterValidCodes(draft.teachingPlaybook.firstFiveMinutesHook.contrastSampleCodes),
        expectedStudentMisconceptionResponse: stripFluff(draft.teachingPlaybook.firstFiveMinutesHook.expectedStudentMisconceptionResponse),
        teacherPivotScript: stripFluff(draft.teachingPlaybook.firstFiveMinutesHook.teacherPivotScript)
      },
      lectureSequence: draft.teachingPlaybook.lectureSequence.map((s) => ({
        ...s,
        title: stripFluff(s.title),
        groundedDataAnchor: stripFluff(s.groundedDataAnchor),
        classroomAction: stripFluff(s.classroomAction),
        probingQuestion: stripFluff(s.probingQuestion),
        samplePairCodes: s.samplePairCodes.filter((c) => scriptByCode.has(c))
      })),
      mechanismStratifiedDrills: draft.teachingPlaybook.mechanismStratifiedDrills.map((d) => ({
        ...d,
        targetCohortDescription: stripFluff(d.targetCohortDescription),
        targetStudentCodes: d.targetStudentCodes.filter((c) => scriptByCode.has(c)),
        diagnosticContrastNote: stripFluff(d.diagnosticContrastNote),
        variantProblemLatex: sanitizeAnalyticsProse(d.variantProblemLatex),
        referenceSolutionLatex: sanitizeAnalyticsProse(d.referenceSolutionLatex),
        verificationCheckpoints: d.verificationCheckpoints.map(stripFluff)
      }))
    },
    epistemicLimitations: limitations.slice(0, 6)
  };
}

export async function runStage4SynthesizerAndGate(params: {
  dataset: NormalizedCohortDataset;
  stage2: Stage2Output;
  graph: Stage3CognitiveGraph;
  config: ModelConfigInput;
  ablation?: AblationConfig;
  stageDurations: { stage1Ms: number; stage2Ms: number; stage3Ms: number };
  operationId?: string;
}): Promise<ArchADiagnosticReport> {
  const startedAt = performance.now();
  const { dataset, stage2, graph, config, ablation, stageDurations, operationId = `arch-a-s4-${Date.now()}` } = params;

  const route = resolveArchAModelEndpoint(config, "synthesizer");
  const digest = buildStage4PromptDigest(dataset, graph);

  let stage4LlmCalls = 0;

  const userPrompt = [
    "请严格依据下方 Stage 3 确定性认知图谱输出的锁定统计与卷面证据，生成面向一线教师的深度学情诊断与课堂讲评处方 JSON。",
    graph.epistemicProfile.scopeTier === "micro_case_study"
      ? `【最高优先级微样本警报】当前仅含 ${dataset.sampleCount} 份样本！严禁使用“全班普遍/普遍存在/群体规律/大面积/班级共性/大多数同学”等任何外推措辞，所有结论必须限定在“本次抽样的 ${dataset.sampleCount} 份样本”范围内！`
      : "",
    JSON.stringify(digest, null, 2)
  ].filter(Boolean).join("\n\n");

  console.log(`[arch-a/stage4] synthesizing ${dataset.templateTitle} (n=${dataset.sampleCount}, model=${route.model}, clusters=${graph.mechanismClusters.length}, ssdc=${graph.sameScoreDivergences.length}, cofail=${graph.coFailureEdges.length}, spurious=${graph.spuriousCorrelationWarnings.length})`);
  const { data: rawInitialDraft } = await callStructured(route.config, {
    model: route.model,
    routeKey: route.routeKey,
    reasoningEffort: route.reasoningEffort,
    system: STAGE4_SYSTEM_PROMPT,
    prompt: userPrompt,
    schemaName: "arch_a_evidence_gated_synthesis",
    schema: synthesisJsonSchema,
    operationId,
    validate: (raw) => {
      try {
        return synthesisOutputSchema.parse(raw);
      } catch (err) {
        console.warn("[arch-a/stage4] schema validate failed:", err instanceof Error ? err.message.slice(0, 300) : String(err));
        throw err;
      }
    }
  });
  stage4LlmCalls += 1;
  console.log(`[arch-a/stage4] initial synthesis done in ${Math.round(performance.now() - startedAt)}ms`);

  const initialDraft = hydrateFindingMembersFromGraph(rawInitialDraft, dataset, graph);

  // Audit pre-gate draft
  const preAudit = auditDraftAgainstGraph(initialDraft, dataset, graph);
  let activeDraft = initialDraft;
  let repairPassesRun = 0;

  if (!ablation?.disableVerificationGate) {
    // If there are substantive prose/epistemic error violations (fluff, over-inference, spurious causality), run 1 targeted LLM repair pass
    const proseErrorViolations = preAudit.violations.filter(
      (v) => v.severity === "error" && (v.code === "FLUFF_PHRASE" || v.code === "SMALL_SAMPLE_OVERINFERENCE" || v.code === "SPURIOUS_CAUSAL_OVERCLAIM")
    );
    if (proseErrorViolations.length > 0) {
      repairPassesRun += 1;
      console.log(`[arch-a/stage4] gate detected ${proseErrorViolations.length} prose/epistemic violation(s), running targeted repair pass...`);
      const repairPrompt = JSON.stringify({
        instruction: "确定性证据校验闸门在你的初稿中检出以下违规项。请逐条精准修正（严禁保留空泛套话、微样本禁外推、无显式传导禁强因果），其余高质量内容保持不变，输出修正后的完整 JSON。",
        violations: proseErrorViolations.slice(0, 15),
        epistemicProfile: graph.epistemicProfile,
        draftToRepair: initialDraft
      });
      try {
        const { data: repaired } = await callStructured(route.config, {
          model: route.model,
          routeKey: route.routeKey,
          reasoningEffort: "low",
          system: STAGE4_SYSTEM_PROMPT,
          prompt: repairPrompt,
          schemaName: "arch_a_evidence_gated_synthesis_repair",
          schema: synthesisJsonSchema,
          operationId,
          validate: (raw) => synthesisOutputSchema.parse(raw)
        });
        stage4LlmCalls += 1;
        activeDraft = hydrateFindingMembersFromGraph(repaired, dataset, graph);
      } catch (err) {
        console.warn("[arch-a/stage4] repair pass fallback to deterministic gate:", err instanceof Error ? err.message.slice(0, 160) : String(err));
      }
    }

    // Deterministic hard-floor enforcement guarantees 100% schema, entity, quote, count, and anti-fluff compliance
    activeDraft = deterministicEnforceGate(activeDraft, dataset, graph);
  }

  const postAudit = auditDraftAgainstGraph(activeDraft, dataset, graph);

  const preViolationKeys = new Set(postAudit.violations.map((v) => `${v.code}:${v.location}:${v.detail}`));
  const mergedViolations: GateViolation[] = preAudit.violations.map((v) => ({
    ...v,
    autoRepaired: !ablation?.disableVerificationGate && !preViolationKeys.has(`${v.code}:${v.location}:${v.detail}`)
  }));

  const verificationAudit: VerificationGateAudit = {
    gateEnabled: !ablation?.disableVerificationGate,
    preGateViolationCount: preAudit.violations.length,
    postGateViolationCount: postAudit.violations.length,
    repairPassesRun,
    fluffHitsBefore: preAudit.fluffHits,
    fluffHitsAfter: postAudit.fluffHits,
    overInferenceHitsBefore: preAudit.overInferenceHits,
    overInferenceHitsAfter: postAudit.overInferenceHits,
    spuriousCausalHitsBefore: preAudit.spuriousCausalHits,
    spuriousCausalHitsAfter: postAudit.spuriousCausalHits,
    entityGroundingRate: postAudit.entityGroundingRate,
    quoteGroundingRate: postAudit.quoteGroundingRate,
    numericGroundingRate: postAudit.numericGroundingRate,
    violations: mergedViolations
  };

  const ep = graph.epistemicProfile;
  const attributedTotal = Math.max(1, ep.surfaceLossCount + ep.deepLossCount);

  const stage4DurationMs = Math.round(performance.now() - startedAt);
  const totalDurationMs = stageDurations.stage1Ms + stageDurations.stage2Ms + stageDurations.stage3Ms + stage4DurationMs;

  const runMode = ablation?.runLabel
    ?? [
      ablation?.disableMicroCoder ? "no_micro_coder" : "micro_coder",
      ablation?.disableGraphMining ? "no_graph_mining" : "graph_mining",
      ablation?.disableVerificationGate ? "no_gate" : "verified_gate"
    ].join("+");

  const playbook: TeachingPlaybook = {
    firstFiveMinutesHook: activeDraft.teachingPlaybook.firstFiveMinutesHook,
    lectureSequence: [...activeDraft.teachingPlaybook.lectureSequence].sort((a, b) => a.stepOrder - b.stepOrder),
    mechanismStratifiedDrills: activeDraft.teachingPlaybook.mechanismStratifiedDrills.map((d) => ({
      ...d,
      targetMechanismLabelZh: MECHANISM_METADATA[d.targetMechanism].labelZh
    }))
  };

  return {
    engineId: "arch-a-graph",
    engineVersion: "2.0.0",
    runMode,
    ablationConfig: ablation ?? {},
    generatedAt: new Date().toISOString(),
    templateId: dataset.templateId,
    templateTitle: dataset.templateTitle,
    questionType: dataset.questionType,
    subject: dataset.subject,
    sampleCount: dataset.sampleCount,
    epistemicProfile: ep,
    executiveSummary: activeDraft.executiveSummary,
    surfaceVsDeepBreakdown: {
      summary: activeDraft.surfaceVsDeepSummary,
      surfaceCount: ep.surfaceLossCount,
      deepCount: ep.deepLossCount,
      blankCount: ep.blankLossCount,
      insufficientEvidenceCount: ep.abstainLossCount,
      surfaceShareOfAttributedLosses: Math.round((ep.surfaceLossCount / attributedTotal) * 10000) / 10000,
      deepShareOfAttributedLosses: Math.round((ep.deepLossCount / attributedTotal) * 10000) / 10000
    },
    findings: activeDraft.findings as GroundedFindingItem[],
    teachingPlaybook: playbook,
    epistemicLimitations: activeDraft.epistemicLimitations,
    verificationAudit,
    telemetry: {
      totalDurationMs,
      stage1DurationMs: stageDurations.stage1Ms,
      stage2DurationMs: stageDurations.stage2Ms,
      stage3DurationMs: stageDurations.stage3Ms,
      stage4DurationMs,
      stage2LlmCalls: stage2.stats.llmCallsMade,
      stage2CacheHits: stage2.stats.llmCacheHits,
      stage4LlmCalls,
      modelsUsed: {
        microCoder: stage2.stats.modelUsed,
        synthesizer: route.model
      }
    },
    deterministicGraphSummary: graph
  };
}
