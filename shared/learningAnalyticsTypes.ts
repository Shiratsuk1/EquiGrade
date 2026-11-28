import type { GradingParadigm, SubjectId } from "./subjectPacks.js";
import type { QuestionType, SavedAsset, ScorePoint } from "./types.js";

export const PHYSICS_COMPETENCY_KEYS = [
  "graph_physics_translation",
  "geometry_and_coupling",
  "sign_direction_and_polarity",
  "non_origin_kinematics",
  "experiment_condition_judgment",
  "instrument_sigfigs_and_reading",
  "unit_scale_and_dimension",
  "symbolic_algebra_and_extrema",
  "exam_pacing_and_blank"
] as const;

export type PhysicsCompetencyKey = typeof PHYSICS_COMPETENCY_KEYS[number];

export const PHYSICS_COMPETENCY_LABELS: Record<PhysicsCompetencyKey, string> = {
  graph_physics_translation: "函数图像斜率/截距/面积物理转化",
  geometry_and_coupling: "空间几何约束与多过程联立消元",
  sign_direction_and_polarity: "过程功热正负与场极性方向约定",
  non_origin_kinematics: "非起点中间态运动学逐差处理",
  experiment_condition_judgment: "实验原理前提与装置规范判据",
  instrument_sigfigs_and_reading: "仪器分度值估读与有效数字规范",
  unit_scale_and_dimension: "单位制换算与坐标轴数量级核查",
  symbolic_algebra_and_extrema: "多参量纯符号化简与代数运算",
  exam_pacing_and_blank: "长题拆解意识与考场时间分配"
};

export const WRONG_ANSWER_CATEGORIES = [
  "mid_derivation_breakdown",
  "algebraic_slip_after_modeling",
  "core_law_misapplied",
  "unit_scale_or_order_of_magnitude",
  "precision_or_sigfigs",
  "sign_unit_or_direction",
  "choice_omission",
  "choice_commission",
  "graph_drawing_defect",
  "specific_relation_error",
  "blank_abandoned",
  "unreadable_or_uncertain"
] as const;

export type WrongAnswerCategory = typeof WRONG_ANSWER_CATEGORIES[number];

export const WRONG_ANSWER_CATEGORY_LABELS: Record<WrongAnswerCategory, string> = {
  mid_derivation_breakdown: "基础公式已列 · 卡在多步关联消元未结题",
  algebraic_slip_after_modeling: "物理方程全对 · 代数联立化简失误",
  core_law_misapplied: "关键物理规律或约束方程建模受阻",
  unit_scale_or_order_of_magnitude: "单位制换算 / 坐标轴数量级倍率错位",
  precision_or_sigfigs: "仪器分度值估读尾零 / 有效数字违规",
  sign_unit_or_direction: "正负号 / 电极极性 / 定性方向判反",
  choice_omission: "实验或概念边界判据不稳（漏选）",
  choice_commission: "干扰项概念混淆误判（错选）",
  graph_drawing_defect: "实验描点拟合 / 图像截距作图失范",
  specific_relation_error: "特定物理定量关系推导失误",
  blank_abandoned: "未动笔空白放弃",
  unreadable_or_uncertain: "涂抹叠写难辨待复核"
};

export type DiscriminationTier =
  | "excellent"
  | "good"
  | "acceptable"
  | "low"
  | "insufficient_sample";

export interface AnalyticsEvidenceSample {
  recordId: string;
  resultId: string;
  /** 课堂投屏严格匿名编号，如 "样本 #014"，杜绝泄露考生身份信息 */
  anonymousCode: string;
  totalScore: number;
  totalMaxScore: number;
  subquestionScore: number;
  subquestionMaxScore: number;
  observedExpression: string;
  confidence: number;
  /** 若批改产物中已保存该小问局部高清切片，提供直接访问路径 */
  cropImageUrl?: string;
  /** 整张答卷原图路径（100% 保底可访问） */
  fullImageUrl: string;
  /** 归一化关注框 [xmin, ymin, xmax, ymax]（0..1000），供整卷上下文定位与无损 SVG 对焦放大 */
  focusBoxNormalized?: [number, number, number, number];
  /** 是否属于不同于参考答案字面表达的等价替代巧解 */
  isAlternativeMethod?: boolean;
  /** 一题多解解法路径中文标签（如「动能定理整体法」「图像面积法」「规范通解」） */
  solutionApproachTag?: string;
  /** 该解法路径的一句话亮点说明 */
  solutionApproachHighlight?: string;
}

export interface SolutionApproachCluster {
  approachKey: string;
  /** 面向教师的清晰中文解法标签，绝不暴露内部枚举键 */
  label: string;
  /** 是否属于区别于标准步骤的一题多解 / 等价巧解 */
  isAlternative: boolean;
  /** 解法亮点一句话 */
  highlight: string;
  /** 采用该解法的满分样本数 */
  count: number;
  /** 占本小问全部满分样本的比例 0..1 */
  shareOfFullScore: number;
  /** 代表匿名满分原卷样本 */
  samples: AnalyticsEvidenceSample[];
}

export interface CohortBatchSliceSummary {
  batchId: string;
  /** 展示名称（若有自定义班名则优先显示自定义班名） */
  label: string;
  /** 自动基于时间段生成的默认名称 */
  defaultLabel: string;
  /** 教师自定义班名 */
  customName?: string;
  startAt: string;
  endAt: string;
  sampleCount: number;
  meanScore: number;
  difficultyIndex: number;
  fullScoreCount: number;
  fullScoreRate: number;
  zeroScoreCount: number;
  /** 本批次首要薄弱点简述 */
  topWeaknessNote: string;
}

export interface CohortBatchSliceContext {
  /** 自动识别自然班级批次的时间间隔阈值（分钟），默认 30 */
  gapMinutes: number;
  /** 当前选中的批次 ID 列表；为空表示「全年级汇总」 */
  selectedBatchIds: string[];
  /** 当前生效范围的友好中文标题 */
  activeScopeLabel: string;
  /** 按时间先后排序的全部自然批次列表 */
  batches: CohortBatchSliceSummary[];
}

export interface ClusterStepEvidenceItem {
  pointId: string;
  pointTitle: string;
  studentEquation?: string;
  diagnosis: string;
}

export interface ClusterStudentProcessTrace {
  recordId: string;
  anonymousCode: string;
  subquestionScore: number;
  subquestionMaxScore: number;
  matchedSteps: string[];
  failedSteps: ClusterStepEvidenceItem[];
  omittedSteps: string[];
  rawTranscriptSnippet?: string;
  finalAnswerNote?: string;
}

export interface WrongAnswerCluster {
  clusterKey: string;
  displayExpression: string;
  category: WrongAnswerCategory;
  /** 基于本簇真实学生作答步骤提炼的具体偏误短签（替代泛化大类标签） */
  evidenceTag?: string;
  count: number;
  /** 占本小问全部错答（incorrect）的比例 0..1 */
  shareOfWrong: number;
  /** 占全批次总有效人数的比例 0..1 */
  shareOfCohort: number;
  samples: AnalyticsEvidenceSample[];
  /** 本簇代表学生的真实解题步骤轨迹、错式与原始推导摘录 */
  studentProcessTraces?: ClusterStudentProcessTrace[];
}

export interface WrongProcessQuoteCluster {
  pointId: string;
  pointTitle: string;
  quoteLatex: string;
  count: number;
  samples: AnalyticsEvidenceSample[];
}

export interface ScorePointDiagnostic {
  pointId: string;
  title: string;
  type: ScorePoint["type"];
  maxScore: number;
  expected: string;
  /** 做对本步的总人数（合并最终全对与过程做对，不暴露内部计分分支） */
  masteredCount: number;
  /** 做对本步比例 0..1 */
  masteryRate: number;
  /** 明确写错该物理关系或计算结果的卷数 */
  wroteWrongCount: number;
  /** 未写出该步骤的卷数（含动笔漏写与未作答） */
  omittedCount: number;
  /** 字迹难辨卷数 */
  unreadableCount: number;
  /** 是否属于本小问建模环节的核心薄弱卡点 */
  isKeyBottleneck: boolean;
}

export interface SubquestionDiagnostic {
  subquestionId: string;
  title: string;
  maxScore: number;
  meanScore: number;
  scoreRate: number;
  discriminationIndex: number | null;
  referenceAnswers: string[];
  /** 实际包含本小问判分记录的有效样本数（兼容中途拆空升级的历史模板，避免被总份数错误稀释） */
  evaluatedSampleCount: number;
  /** 本小问得满分人数 */
  fullSubqCount: number;
  /** 本小问获得部分分或动笔推导中途未结题的非零/半对人数（full + partialOrStalled + zero === evaluatedSampleCount） */
  partialOrStalledCount: number;
  /** 本小问得 0 分人数（含未动笔空白与全错） */
  zeroSubqCount: number;
  statusCounts: {
    correct: number;
    incorrect: number;
    missing: number;
    uncertain: number;
  };
  /** 完全空白未动笔人数 */
  pureBlankCount: number;
  /** 有手写推导过程但未写出最终结论人数 */
  attemptedMissingResultCount: number;
  /** 检测到涂改划除废弃笔迹且最终答错的摇摆失分人数 */
  alteredToWrongCount: number;
  categoryBreakdown: Array<{
    category: WrongAnswerCategory;
    label: string;
    specificContextHint: string;
    count: number;
    pointsLost: number;
    shareOfSubquestionLoss: number;
  }>;
  points: ScorePointDiagnostic[];
  topWrongClusters: WrongAnswerCluster[];
  wrongProcessClusters: WrongProcessQuoteCluster[];
  exemplarSamples: AnalyticsEvidenceSample[];
  /** 满分卷按「一题多解 / 巧解」解法路径归类后的聚合结果 */
  solutionApproaches?: SolutionApproachCluster[];
}

export interface CohortAnalyticsL1Report {
  templateId: string;
  templateTitle: string;
  questionType: QuestionType;
  rubricVersion: number;
  totalScore: number;
  generatedAt: string;
  historyRevision: string;
  timeSpan: {
    earliestAt: string | null;
    latestAt: string | null;
  };
  identityBoundaryNote: string;
  sampleCount: number;
  supersededCount: number;
  pendingReviewCount: number;
  meanScore: number;
  medianScore: number;
  stdDev: number;
  minScore: number;
  maxScoreObserved: number;
  /** 全批得分率 P = 均分 / 满分（0..1） */
  difficultyIndex: number;
  /** 区分度指数 D = 高分组前27%得分率 - 低分组后27%得分率 */
  discriminationIndex: number | null;
  discriminationTier: DiscriminationTier;
  fullScoreCount: number;
  fullScoreRate: number;
  zeroScoreCount: number;
  zeroScoreRate: number;
  pureBlankSheetCount: number;
  attemptedZeroScoreCount: number;
  scoreHistogram: Array<{
    bucketLabel: string;
    minScore: number;
    maxScore: number;
    count: number;
    rate: number;
  }>;
  proficiencyBands: Array<{
    band: "excellent" | "good" | "pass" | "weak";
    label: string;
    rangeText: string;
    count: number;
    rate: number;
  }>;
  lossAttribution: Array<{
    category: WrongAnswerCategory;
    competencyKey: PhysicsCompetencyKey;
    label: string;
    specificContextHint: string;
    instanceCount: number;
    pointsLost: number;
    shareOfTotalLostPoints: number;
  }>;
  primaryBottleneckSummary: string;
  subquestions: SubquestionDiagnostic[];
  /** 跨小问/跨步骤条件失分矩阵（含双侧 Fisher 精确检验与零变异保护，零 LLM 成本） */
  crossSubquestionDependencies?: CrossSubquestionDependencyEdge[];
  /** 同分异因得分向量子群拆解（穿透平均分与同分假象，零 LLM 成本） */
  sameScoreDivergentClusters?: SameScoreDivergentGroup[];
  /** 样本噪声、白卷、拆空迁移与统计可靠度信号 */
  sampleQualitySignals?: CohortSampleQualitySignals;
  /** 多学科元数据（由 resolveRubricProfile 只读注入） */
  subjectId?: SubjectId;
  gradingParadigm?: GradingParadigm;
}

export interface CrossSubquestionDependencyEdge {
  fromId: string;
  fromTitle: string;
  toId: string;
  toTitle: string;
  /** 前问失分时后问失分率 P(fail_to | fail_from) */
  pFailGivenFail: number;
  /** 前问满分时后问失分率 P(fail_to | pass_from) */
  pFailGivenPass: number;
  /** 条件失分差值 Δ = pFailGivenFail - pFailGivenPass */
  conditionalDelta: number;
  /** 2×2 列联表 Phi 相关系数（零变异时为 0） */
  phi: number;
  /** 双侧 Fisher 精确检验 p 值（零变异时为 1） */
  fisherPValue: number;
  /** 双问同失分人数 */
  bothFailedCount: number;
  /** 逆序免疫人数（前问失分但后问拿满分） */
  inverseImmuneCount: number;
  /** 仅后问失分人数（前问满分但后问失分） */
  onlyTargetFailedCount: number;
  /** 双问同满分人数 */
  bothPassedCount: number;
  /** 同时包含两问有效判分记录的配对样本数 */
  sampleDenom: number;
  /** 是否存在边际零变异（单侧全对或全错） */
  isZeroVariance: boolean;
  /** 确定性关联类型（统计先验，非直接因果） */
  relationKind:
    | "strong_propagation_candidate"
    | "decoupled_or_independent"
    | "inverse_immune_notable"
    | "zero_variance";
}

export interface SameScoreDivergentSubgroup {
  subgroupKey: string;
  /** 面向教师的清晰中文分群概括 */
  label: string;
  /** 得分向量签名，如 "1:4|2:2|3:0" */
  vectorSignature: string;
  count: number;
  recordIds: string[];
  anonymousCodes: string[];
  representativeSamples?: AnalyticsEvidenceSample[];
}

export interface SameScoreDivergentGroup {
  scoreBandLabel: string;
  scoreValue: number;
  maxScore: number;
  totalAtScore: number;
  /** 同分档内部路径分裂度（0..1） */
  divergenceIndex: number;
  subgroups: SameScoreDivergentSubgroup[];
}

export type CohortSampleReliabilityTier = "high" | "moderate" | "low" | "insufficient";

export interface CohortSampleQualitySignals {
  noiseRecordCount: number;
  noiseRecordIds: string[];
  needsReviewCount: number;
  pureBlankSheetCount: number;
  pureBlankRecordIds: string[];
  schemaMigratedSubqIds: string[];
  schemaMigrationNotes: string[];
  reliabilityTier: CohortSampleReliabilityTier;
  teacherCautionNotes: string[];
}

export interface CohortCommonWeaknessItem {
  competencyKey: PhysicsCompetencyKey;
  competencyLabel: string;
  /** 本题具体暴露的问题处理薄弱点标题 */
  specificWeaknessTitle: string;
  /** 严格引用锁定统计的人数与失分证据 */
  evidenceSummary: string;
  affectedStudentCount: number;
  /** 针对该类物理问题处理的根因剖析与课堂通用抓手 */
  teachingPrescription: string;
}

export interface ClusterPedagogicalReview {
  /** 对应本小问 topWrongClusters 的 1-based 排名（1, 2, 3...） */
  clusterRank: number;
  observedExpression: string;
  /** 6～14 字精准病因短签，原位替代宽泛分类名 */
  shortErrorTag: string;
  /** 回到原题具体条件/选项，剖析学生为什么会得出这个错误答案 */
  whyWrong: string;
  /** 课堂上如何通过追问、极端反例或板书对比把学生引回正确物理思路 */
  howToLeadBack: string;
}

export interface ProcessPedagogicalReview {
  /** 对应本小问 wrongProcessClusters 的 1-based 排名 */
  processRank: number;
  quoteLatex: string;
  whyWrong: string;
  howToLeadBack: string;
}

export interface SubquestionPedagogicalInsight {
  subquestionId: string;
  /**
   * 回到原题本源：
   * - 选择题必须拆解本题各选项（A/B/C/D）各自的物理含义及彼此构成的实验/概念关联；
   * - 填空/作图/计算大题必须拆解本问从题干条件到待求量的核心物理逻辑链与隐含条件。
   */
  questionEssenceAndOptionMap: string;
  /** 若本问存在明显低得分率步骤，点明为何卡死及课堂如何搭桥突破 */
  stepBottleneckGuidance?: string;
  /** 本问最值得抄上黑板的一组正误对照板书式（LaTeX） */
  boardContrastLatex?: string;
  clusterReviews: ClusterPedagogicalReview[];
  processReviews: ProcessPedagogicalReview[];
}

export const DEEP_DIAGNOSIS_VERDICT_LABELS = {
  confirmed: "卷面实证确立",
  refined: "反例修正后确立",
  insufficient_evidence: "证据不足暂不外推"
} as const;
export type DeepDiagnosisVerdict = keyof typeof DEEP_DIAGNOSIS_VERDICT_LABELS;

export const DEEP_DIAGNOSIS_SCOPE_LABELS = {
  cohort: "全班共性规律",
  subgroup: "特定群体分层现象",
  individual_case: "零星个案观察",
  insufficient_evidence: "证据不足留白"
} as const;
export type DeepDiagnosisScope = keyof typeof DEEP_DIAGNOSIS_SCOPE_LABELS;

export const DEEP_DIAGNOSIS_CONFIDENCE_LABELS = {
  high: "高确信度",
  medium: "中等确信度",
  low: "初步线索",
  abstain: "诚实弃权"
} as const;
export type DeepDiagnosisConfidence = keyof typeof DEEP_DIAGNOSIS_CONFIDENCE_LABELS;

export const DEEP_DIAGNOSIS_CATEGORY_LABELS = {
  surface_execution: "表层执行与规范失误",
  deep_cognitive: "深层概念与建模缺陷",
  strategy_divergence: "解题路径与策略分化",
  structural_blindspot: "跨问结构与隐性盲区",
  insufficient_evidence: "证据不足暂不归因",
  mixed: "复合型失分机制"
} as const;
export type DeepDiagnosisCategory = keyof typeof DEEP_DIAGNOSIS_CATEGORY_LABELS;

export const DEEP_DIAGNOSIS_BLINDSPOT_LABELS = {
  same_score_different_cause: "同分异因隐性分层",
  cross_step_propagation: "跨问误差传导链",
  high_scorer_bottleneck: "高分段隐性盲区",
  low_scorer_high_leverage: "低分段高杠杆提分点",
  strategy_path_divergence: "解法路径分化",
  effort_score_paradox: "动笔受阻未结题",
  standard_weakness: "主干共性卡点",
  other: "其他专项发现"
} as const;
export type DeepDiagnosisBlindspotType = keyof typeof DEEP_DIAGNOSIS_BLINDSPOT_LABELS;

export const DEEP_DIAGNOSIS_ANCHOR_ROLE_LABELS = {
  supporting: "核心实证样本",
  contrast_positive: "正面规范对照",
  contrast_negative: "典型偏离对照",
  counterexample: "反例与免疫对照"
} as const;
export type DeepDiagnosisAnchorRole = keyof typeof DEEP_DIAGNOSIS_ANCHOR_ROLE_LABELS;

export const DEEP_DIAGNOSIS_RELIABILITY_LABELS = {
  robust: "样本充足 · 可支撑全班讲评定调",
  moderate: "样本适中 · 结论聚焦已核验群体",
  low_sample_exploratory: "小样本探索 · 仅作个案参考，严禁外推全班",
  insufficient: "有效证据不足 · 仅如实呈现卷面边界"
} as const;
export type DeepDiagnosisReliabilityLevel = keyof typeof DEEP_DIAGNOSIS_RELIABILITY_LABELS;

export const DEEP_DIAGNOSIS_CONTRAST_KIND_LABELS = {
  same_score_divergence: "同分异因对照",
  near_miss_vs_full: "临门一脚 vs 满分规范",
  tier_watershed: "梯队分水岭对照",
  cross_question_transfer: "跨问传导 vs 免疫对照",
  error_vs_exemplar: "典型错例 vs 规范范例"
} as const;
export type DeepDiagnosisContrastKind = keyof typeof DEEP_DIAGNOSIS_CONTRAST_KIND_LABELS;

export const DEEP_DIAGNOSIS_TIER_LABELS = {
  foundation: "基础保底组",
  breakthrough: "关键突破组",
  extension: "拔尖清雷组"
} as const;
export type DeepDiagnosisTierKind = keyof typeof DEEP_DIAGNOSIS_TIER_LABELS;

export interface DeepDiagnosisSampleScopeAssessment {
  sampleCount: number;
  reliabilityLevel: DeepDiagnosisReliabilityLevel;
  generalizationPolicy: string;
  honestBoundaryNote?: string;
}

export interface DeepDiagnosisEvidenceAnchor {
  recordId: string;
  resultId?: string;
  anonymousCode: string;
  subquestionId: string;
  pointId?: string;
  quote: string;
  studentTotalScore: number;
  totalMaxScore: number;
  subquestionScore: number;
  subquestionMaxScore: number;
  role: DeepDiagnosisAnchorRole;
  note?: string;
  cropImageUrl?: string;
  fullImageUrl?: string;
  focusBoxNormalized?: [number, number, number, number];
}

export interface DeepDiagnosisVerifiedFinding {
  findingId: string;
  title: string;
  verdict: DeepDiagnosisVerdict;
  scope: DeepDiagnosisScope;
  confidence: DeepDiagnosisConfidence;
  category: DeepDiagnosisCategory;
  blindspotType: DeepDiagnosisBlindspotType;
  /** 多学科开放式中文学科能力短签 */
  domainSkillTag?: string;
  subquestionIds: string[];
  scorePointIds: string[];
  reportedAffectedCount: number;
  denominatorCount: number;
  denominatorLabel: string;
  affectedRecordIds: string[];
  claim: string;
  mechanismAnalysis: string;
  surfaceVsDeepDistinction?: string;
  evidenceAnchors: DeepDiagnosisEvidenceAnchor[];
  counterexamplesOrLimits: string;
}

export interface DeepDiagnosisHiddenSubgroup {
  subgroupId: string;
  label: string;
  subgroupKind?: "same_score_divergence" | "high_scorer_blindspot" | "low_scorer_leverage" | "strategy_path" | "other";
  scoreRangeDescription: string;
  recordIds: string[];
  anonymousCodes?: string[];
  reportedCount: number;
  distinguishingMechanism: string;
  contrastsWithSubgroupId?: string;
  stratifiedStrategy?: string;
  representativeAnchors?: DeepDiagnosisEvidenceAnchor[];
}

export interface DeepDiagnosisContrastPair {
  pairId: string;
  contrastKind: DeepDiagnosisContrastKind;
  title: string;
  subquestionId: string;
  pointId?: string;
  recordIdA: string;
  anonymousCodeA: string;
  roleA: string;
  quoteA: string;
  scoreA: number;
  subquestionScoreA: number;
  subquestionMaxScore: number;
  totalMaxScore: number;
  cropImageUrlA?: string;
  fullImageUrlA?: string;
  focusBoxNormalizedA?: [number, number, number, number];
  recordIdB: string;
  anonymousCodeB: string;
  roleB: string;
  quoteB: string;
  scoreB: number;
  subquestionScoreB: number;
  cropImageUrlB?: string;
  fullImageUrlB?: string;
  focusBoxNormalizedB?: [number, number, number, number];
  divergenceSummary: string;
  teachingPrompt: string;
  counterexampleHint?: string;
}

export interface DeepDiagnosisLectureStep {
  order: number;
  title: string;
  minutes: number;
  priority: "critical" | "moderate" | "brief";
  targetFindingIds: string[];
  contrastPairIds?: string[];
  contrastExampleRecordIds: string[];
  classroomQuestion: string;
  boardAction: string;
}

export interface DeepDiagnosisStratifiedIntervention {
  tierKind?: DeepDiagnosisTierKind;
  targetGroupLabel: string;
  targetMechanism: string;
  targetRecordIds: string[];
  interventionGoal: string;
  variantTaskPrompt: string;
  expectedCheck: string;
  /** 教师详案参考解析与核验要点（学生无答案单自动剥离） */
  referenceSolution?: string;
}

export interface DeepDiagnosisAbstentionItem {
  topic: string;
  reason: string;
  affectedRecordIds: string[];
  sampleSizeWarning: boolean;
}

export interface DeepCohortDiagnosisV3 {
  version: 3;
  subjectId?: SubjectId;
  gradingParadigm?: GradingParadigm;
  sampleScopeAssessment: DeepDiagnosisSampleScopeAssessment;
  openingEntryPoint: string;
  verifiedFindings: DeepDiagnosisVerifiedFinding[];
  hiddenSubgroups: DeepDiagnosisHiddenSubgroup[];
  contrastPairs: DeepDiagnosisContrastPair[];
  lectureSteps: DeepDiagnosisLectureStep[];
  stratifiedInterventions: DeepDiagnosisStratifiedIntervention[];
  abstentionsAndLimitations: DeepDiagnosisAbstentionItem[];
  /** 内部运行元信息（仅用于日志/版本追踪，严禁泄露到教师可见正文） */
  engineMeta?: {
    architectureId: string;
    stagesRun: string[];
    falsifiedCount?: number;
    filteredAnchorCount?: number;
    isSliceProjected?: boolean;
  };
}

export interface CohortAnalyticsL2Briefing {
  schemaVersion: 2 | 3;
  templateId: string;
  generatedAt: string;
  basedOnSampleCount: number;
  basedOnRevision: string;
  annotationFingerprint?: string;
  annotationFindingIds?: string[];
  modelName: string;
  routeKey: "cohort_learning_analytics";
  durationMs: number;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    reasoningTokens?: number;
  };
  executiveSummary: string;
  commonWeaknesses: CohortCommonWeaknessItem[];
  subquestionInsights: SubquestionPedagogicalInsight[];
  lectureScript: Array<{
    stepOrder: number;
    segmentTitle: string;
    suggestedMinutes: number;
    priority: "critical" | "moderate" | "brief";
    dataEvidence: string;
    boardAction: string;
  }>;
  variantExercises: Array<{
    title: string;
    targetedWeakness: string;
    problemStatementLatex: string;
    referenceAnswerLatex: string;
    keyAnalysisLatex: string;
  }>;
  /** EquiGrade Deep Diagnosis V3 三核融合深度诊断包（旧版 v2 缓存缺省时平滑降级） */
  deepDiagnosis?: DeepCohortDiagnosisV3;
}

export interface CohortAnalyticsOverviewItem {
  templateId: string;
  title: string;
  questionType: QuestionType;
  totalScore: number;
  builtIn: boolean;
  updatedAt: string;
  sampleCount: number;
  meanScore: number | null;
  difficultyIndex: number | null;
  discriminationIndex: number | null;
  fullScoreRate: number | null;
  zeroScoreRate: number | null;
  primaryBottleneckSummary: string;
  hasL2Briefing: boolean;
  l2GeneratedAt?: string;
  l2ModelName?: string;
}

export interface CrossCohortWeaknessSummaryItem {
  competencyKey: PhysicsCompetencyKey;
  competencyLabel: string;
  cohortCount: number;
  totalAffectedInstances: number;
  relatedCohorts: Array<{
    templateId: string;
    templateTitle: string;
    specificSummary: string;
    affectedCount: number;
  }>;
}

export interface CohortAnalyticsOverviewResponse {
  cohorts: CohortAnalyticsOverviewItem[];
  crossCohortWeaknesses: CrossCohortWeaknessSummaryItem[];
}

export interface StructuredRubricStep {
  id: string;
  title: string;
  expected: string;
  score: number;
}

export interface StructuredRubricSubquestion {
  subquestionId: string;
  title: string;
  maxScore: number;
  referenceAnswers: string[];
  steps: StructuredRubricStep[];
}

export interface CohortAnalyticsMaterials {
  questionText: string;
  /** 是否存在独立手工录入的题干文本（若为 false 且存在 questionImages，说明 questionText 仅为图片 OCR 副本，投屏应优先大图展示原题图） */
  hasDedicatedQuestionText: boolean;
  referenceText: string;
  questionImages: SavedAsset[];
  referenceImages: SavedAsset[];
  /** 若存在纯装置裁剪图（不含重复题干文字），优先用于第二章右栏展示 */
  diagramAsset?: SavedAsset;
  /** 结构化转写后的官方评分标准与分步赋分，避免展示压缩模糊的整页扫描图 */
  structuredRubric?: StructuredRubricSubquestion[];
}

export interface CohortEvidenceExample {
  label: string;
  quote: string;
  photoUrl?: string;
  meaning: string;
  tag?: string;
  tagTone?: "err" | "ok" | "neutral";
  width?: number;
  height?: number;
  layoutHint?: "portrait" | "landscape";
}

export interface CohortEvidenceFinding {
  id: string;
  /** 优先绑定具体小问编号（如 "1" / "2" / "3"），通用支持任意题目结构 */
  subquestionId?: string;
  /** 兼容历史版阶段标识 */
  phase?: string;
  title: string;
  count: number;
  denominator: number;
  denominatorLabel: string;
  badgeText?: string;
  badgeTone?: "default" | "warn" | "critical";
  memberLabels?: string[];
  denominatorLabels?: string[];
  observation: string;
  derivation: string;
  classroomQuestion: string;
  misconceptionMatrix?: Array<{
    answer: string;
    countText: string;
    diagnosis: string;
  }>;
  simJump?: {
    preset?: string;
    landmark?: string;
    graphMode?: "vt" | "ek";
    label: string;
  };
  examples: CohortEvidenceExample[];
}

export interface CohortEvidenceMainlineCard {
  subquestionId: string;
  subqLabel: string;
  priorityLabel: string;
  priorityTone: "brief" | "critical" | "tiered";
  headlineMetric: string;
  metricSub?: string;
  title: string;
  summary: string;
  footerText?: string;
}

export interface CohortEvidencePacingStep {
  subquestionId: string;
  label: string;
  minutes: number;
  focus?: boolean;
}

export interface CohortAnalyticsPayload {
  l1: CohortAnalyticsL1Report;
  l2: CohortAnalyticsL2Briefing | null;
  isL2Stale: boolean;
  materials: CohortAnalyticsMaterials;
  previousBriefings?: Array<{ briefing: CohortAnalyticsL2Briefing; isStale: boolean }>;
  evidenceEdition?: CohortEvidenceEdition;
  /** 平行班 / 批改时间自然批次切片上下文 */
  batchSlice?: CohortBatchSliceContext;
}

export interface CohortEvidenceEdition {
  schemaVersion?: 2;
  generatedAt: string;
  scopeNote: string;
  cohortBaselineNote?: string;
  symbolGuards?: string[];
  pacingPlan?: CohortEvidencePacingStep[];
  mainlineCards?: CohortEvidenceMainlineCard[];
  findings: CohortEvidenceFinding[];
}
