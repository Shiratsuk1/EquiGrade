import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionRubric } from "../../../shared/types.js";
import { POLITICS_SUBJECT_PACK } from "../../../shared/subjectPacks/packs/politics.js";
import {
  auditPoliticsDialecticalSides,
  auditPoliticsDualLayerBinding,
  auditPoliticsModuleBoundary,
  auditPoliticsSubjectiveResponse,
  auditPoliticsValueRedline,
  politicsVerifierPlugin,
  verifyPoliticsAtomicAnswer
} from "./politicsVerifier.js";

function makePoliticsSubquestion(overrides: Partial<SubquestionRubric> = {}): SubquestionRubric {
  return {
    id: "q1",
    title: "（1）结合材料，运用《经济与社会》知识，分析S市推动制造业高质量发展的举措",
    maxScore: 8,
    finalAnswerPolicy: "process_required",
    finalAnswers: [],
    scoringAggregation: "any_k_cap",
    pointCapCount: 2,
    requiredModuleScope: "经济与社会",
    scorePoints: [
      {
        id: "p1",
        title: "有效市场与有为政府结合",
        description: "教材原理+结合S市营商环境与智能制造补贴分析",
        score: 4,
        type: "text",
        expected: "发挥市场决定性作用与更好发挥政府宏观调控作用相结合，优化S市营商环境",
        pointKind: "keypoint",
        requiredModuleScope: "经济与社会",
        ...({ dualLayerBinding: true } as object)
      },
      {
        id: "p2",
        title: "贯彻新发展理念推动产业升级",
        description: "教材原理+结合S市新能源电池产业链分析",
        score: 4,
        type: "text",
        expected: "贯彻创新发展、绿色发展理念，完善新能源产业链",
        pointKind: "keypoint",
        requiredModuleScope: "经济与社会",
        ...({ dualLayerBinding: true } as object)
      }
    ],
    deductions: [],
    ...overrides
  };
}

function makePoliticsRubric(sq: SubquestionRubric, overrides: Partial<Rubric> = {}): Rubric {
  return {
    title: "18.S市制造业高质量发展经济分析",
    recognizedQuestionText:
      "近年来，S市设立智能制造专项引导基金，减免新能源电池产业链企业税费，依托工业互联网平台撮合中小企业订单，推动传统装备制造业向绿色低碳转型。结合材料，运用《经济与社会》知识，分析S市推动制造业高质量发展的举措。（8分）",
    version: 1,
    status: "saved",
    questionType: "large",
    subject: "politics",
    gradeLevel: "high",
    gradingParadigm: "point_matching",
    totalScore: sq.maxScore,
    subquestions: [sq],
    warnings: [],
    ...overrides
  };
}

describe("POLITICS_SUBJECT_PACK & politicsVerifierPlugin", () => {
  it("covers all 6 senior-high politics curriculum modules in pika_v1 pack", () => {
    expect(POLITICS_SUBJECT_PACK.id).toBe("politics");
    expect(POLITICS_SUBJECT_PACK.packVersion).toBe("pika_v1");
    const moduleLabels = (POLITICS_SUBJECT_PACK.curriculumModules ?? []).map((m) => m.label);
    expect(moduleLabels).toEqual([
      "经济与社会",
      "政治与法治",
      "哲学与文化",
      "法律与生活",
      "当代国际政治与经济",
      "逻辑与思维"
    ]);
    expect(politicsVerifierPlugin.subject).toBe("politics");
  });

  describe("verifyPoliticsAtomicAnswer", () => {
    it("vetoes confusable political terminology typos such as 法制 vs 法治 and 权力 vs 权利", () => {
      const sq = makePoliticsSubquestion({
        id: "b1",
        maxScore: 2,
        finalAnswers: [{ expression: "法治政府" }]
      });
      const res = verifyPoliticsAtomicAnswer({
        subject: "politics",
        gradingParadigm: "atomic_blank",
        studentExpr: "法制政府",
        rules: sq.finalAnswers,
        subquestion: sq
      });
      expect(res?.summary.effectiveMatchStatus).toBe("contradictory");
      expect(res?.vetoReason).toContain("法制");
      expect(res?.vetoReason).toContain("法治");
    });

    it("verifies standard multiple-choice answers", () => {
      const sq = makePoliticsSubquestion({
        id: "c1",
        maxScore: 3,
        finalAnswers: [{ expression: "C" }]
      });
      const ok = verifyPoliticsAtomicAnswer({
        subject: "politics",
        gradingParadigm: "atomic_blank",
        studentExpr: "C",
        rules: sq.finalAnswers,
        subquestion: sq
      });
      expect(ok?.summary.effectiveMatchStatus).toBe("equivalent");
    });
  });

  describe("Hard curriculum module boundary isolation", () => {
    it("zero-tolerates cross-module answers across all 6 textbook modules", () => {
      const econVsLaw = auditPoliticsModuleBoundary({
        scopeText: "运用《经济与社会》知识",
        studentText: "企业应当依法履行合同订立义务，承担违约责任与侵权责任，维护知识产权和消费者权益。"
      });
      expect(econVsLaw.violated).toBe(true);
      expect(econVsLaw.detectedOutOfScopeModules.some((m) => m.id === "law_and_life")).toBe(true);

      const intlVsLogic = auditPoliticsModuleBoundary({
        scopeText: "运用《当代国际政治与经济》知识",
        studentText: "该推理违背了同一律和矛盾律，犯了偷换概念的三段论逻辑错误。"
      });
      expect(intlVsLogic.violated).toBe(true);
      expect(intlVsLogic.detectedOutOfScopeModules.some((m) => m.id === "logic_and_thinking")).toBe(true);
    });

    it("enforces fine-grained philosophy sub-module isolation (唯物辩证法 vs 唯物史观)", () => {
      const subViolation = auditPoliticsModuleBoundary({
        scopeText: "运用《哲学与文化》中唯物辩证法知识分析",
        studentText: "社会存在决定社会意识，人民群众是历史的创造者，应坚持群众观点和群众路线。"
      });
      expect(subViolation.violated).toBe(true);
      expect(subViolation.detectedOutOfScopeModules.some((m) => m.id === "philosophy_historical_materialism")).toBe(true);

      const inSubScope = auditPoliticsModuleBoundary({
        scopeText: "运用《哲学与文化》中唯物辩证法知识分析",
        studentText: "坚持矛盾的对立统一，做到具体问题具体分析，统筹整体与部分关系。"
      });
      expect(inSubScope.violated).toBe(false);
    });

    it("caps cross-module point to 0 in auditPoliticsSubjectiveResponse", () => {
      const sq = makePoliticsSubquestion();
      const rubric = makePoliticsRubric(sq);
      const quote = "坚持人民代表大会制度和法治政府建设，做到科学立法、严格执法、公正司法，保障全过程人民民主。";

      const res = auditPoliticsSubjectiveResponse({
        subject: "politics",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: quote,
        questionText: rubric.recognizedQuestionText,
        pointDecisions: [
          {
            pointId: "p1",
            status: "satisfied",
            awardedScore: 4,
            hasPartialScore: false,
            evidenceQuote: quote,
            reason: "提及政府作为",
            confidence: 0.85,
            requiresReview: false,
            reviewReason: ""
          }
        ]
      });

      const violation = res.findings.find((f) => f.kind === "module_boundary_violation");
      expect(violation).toBeDefined();
      expect(violation?.pointScoreCap).toEqual({ pointId: "p1", maxScore: 0 });
      expect(violation?.requiresHumanReview).toBe(true);
      expect(res.extraConflictTriggers).toContain("keypoint_hallucination_audit");
    });
  });

  describe("Dual-layer binding (教材核心原理术语 + 结合材料分析)", () => {
    const stem =
      "S市设立智能制造专项引导基金，减免新能源电池产业链企业税费，依托工业互联网平台撮合中小企业订单，推动传统装备制造业绿色低碳转型。";

    it("accepts response containing both textbook principles and concrete material analysis", () => {
      const audit = auditPoliticsDualLayerBinding({
        studentEvidenceText: "坚持有效市场与有为政府相结合，S市通过宏观调控设立智能制造专项引导基金并减免新能源电池企业税费，激发市场活力。",
        questionText: stem
      });
      expect(audit.status).toBe("both_present");
      expect(audit.hasTextbookPrinciple).toBe(true);
      expect(audit.hasMaterialAnalysis).toBe(true);
      expect(audit.matchedMaterialAnchors.length).toBeGreaterThan(0);
    });

    it("caps principle-only rote memorization without material binding to half score", () => {
      const sq = makePoliticsSubquestion();
      const rubric = makePoliticsRubric(sq);
      const roteText = "坚持社会主义市场经济体制，充分发挥市场决定性作用，更好发挥政府宏观调控作用，贯彻新发展理念实现高质量发展。";

      const res = auditPoliticsSubjectiveResponse({
        subject: "politics",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: roteText,
        questionText: rubric.recognizedQuestionText,
        pointDecisions: [
          {
            pointId: "p1",
            status: "satisfied",
            awardedScore: 4,
            hasPartialScore: false,
            evidenceQuote: roteText,
            reason: "写出市场与政府关系",
            confidence: 0.9,
            requiresReview: false,
            reviewReason: ""
          }
        ]
      });
      const gap = res.findings.find((f) => f.pointId === "p1" && f.kind === "causal_chain_gap");
      expect(gap).toBeDefined();
      expect(gap?.pointScoreCap).toEqual({ pointId: "p1", maxScore: 2 });
      expect(gap?.requiresHumanReview).toBe(true);
    });

    it("flags material-only plain paraphrase lacking textbook principle terminology", () => {
      const audit = auditPoliticsDualLayerBinding({
        studentEvidenceText: "材料中S市拿钱建了智能制造引导基金，少收电池厂的税，还用工业互联网帮小厂找订单。",
        questionText: stem
      });
      expect(audit.status).toBe("material_only");
      expect(audit.hasTextbookPrinciple).toBe(false);
      expect(audit.hasMaterialAnalysis).toBe(true);
    });

    it("does not mis-filter concrete material terms like 政务公开 and 环保条例 (preserves 6/6 full score while still capping rote answers)", () => {
      const govStem =
        "某市出台环保条例并全面推行政务公开，邀请市民代表参与环保审批听证。结合材料，运用《政治与法治》知识，说明该市推进法治政府建设的举措。（6分）";
      const sq: SubquestionRubric = {
        id: "q_gov",
        title: "（1）结合材料，运用《政治与法治》知识，说明该市推进法治政府建设的举措",
        maxScore: 6,
        finalAnswerPolicy: "process_required",
        finalAnswers: [],
        scoringAggregation: "sum_points",
        requiredModuleScope: "政治与法治",
        scorePoints: [
          {
            id: "gp1",
            title: "依法行政与严格执法（结合环保条例）",
            description: "原理+结合环保条例分析",
            score: 3,
            type: "text",
            expected: "依法行政、严格执法，通过落实环保条例规范行政行为",
            pointKind: "keypoint",
            requiredModuleScope: "政治与法治",
            ...({ dualLayerBinding: true } as object)
          },
          {
            id: "gp2",
            title: "建设公开公正的法治政府（结合政务公开）",
            description: "原理+结合政务公开分析",
            score: 3,
            type: "text",
            expected: "建设法治政府，推行政务公开保障公民知情权与监督权",
            pointKind: "keypoint",
            requiredModuleScope: "政治与法治",
            ...({ dualLayerBinding: true } as object)
          }
        ],
        deductions: []
      };
      const rubric = makePoliticsRubric(sq, {
        title: "19.法治政府建设材料分析",
        recognizedQuestionText: govStem
      });

      const fullAnswer =
        "① 坚持依法行政和严格执法，通过制定落实环保条例规范政府权力运行；\n"
        + "② 坚持法治政府建设，全面推进政务公开，保障公民知情权与监督权。";
      const fullRes = auditPoliticsSubjectiveResponse({
        subject: "politics",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: fullAnswer,
        questionText: govStem,
        pointDecisions: [
          {
            pointId: "gp1",
            status: "satisfied",
            awardedScore: 3,
            hasPartialScore: false,
            evidenceQuote: "坚持依法行政和严格执法，通过制定落实环保条例规范政府权力运行",
            reason: "原理与环保条例结合准确",
            confidence: 0.95,
            requiresReview: false,
            reviewReason: ""
          },
          {
            pointId: "gp2",
            status: "satisfied",
            awardedScore: 3,
            hasPartialScore: false,
            evidenceQuote: "坚持法治政府建设，全面推进政务公开，保障公民知情权与监督权",
            reason: "原理与政务公开结合准确",
            confidence: 0.95,
            requiresReview: false,
            reviewReason: ""
          }
        ]
      });
      expect(fullRes.findings.filter((f) => f.severity === "cap_score")).toEqual([]);
      expect(fullRes.extraReviewReasons).toEqual([]);

      // Anti-gaming negative case 1: pure rote memorization without citing 环保条例/政务公开/听证 still gets capped 6 -> 3
      const roteAnswer = "坚持党的领导、依法治国和严格执法，建设职能科学、权责法定、人民满意的法治政府。";
      const roteRes = auditPoliticsSubjectiveResponse({
        subject: "politics",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: roteAnswer,
        questionText: govStem,
        pointDecisions: [
          {
            pointId: "gp1",
            status: "satisfied",
            awardedScore: 3,
            hasPartialScore: false,
            evidenceQuote: roteAnswer,
            reason: "写出依法治国与严格执法",
            confidence: 0.85,
            requiresReview: false,
            reviewReason: ""
          },
          {
            pointId: "gp2",
            status: "satisfied",
            awardedScore: 3,
            hasPartialScore: false,
            evidenceQuote: roteAnswer,
            reason: "写出法治政府",
            confidence: 0.85,
            requiresReview: false,
            reviewReason: ""
          }
        ]
      });
      const caps = roteRes.findings.filter((f) => f.severity === "cap_score");
      expect(caps.length).toBe(2);
      expect(caps.every((c) => c.pointScoreCap?.maxScore === 1.5)).toBe(true);

      // Anti-gaming negative case 2: single bare overlap term "政务公开" without another textbook principle cannot self-satisfy both layers
      const bareTermAudit = auditPoliticsDualLayerBinding({
        studentEvidenceText: "推进政务公开。",
        questionText: govStem
      });
      expect(bareTermAudit.status).toBe("principle_only");
    });
  });

  describe("Dialectical two-sided check (辨析题) & Value Redline Guard", () => {
    it("passes balanced two-sided dialectical analysis and caps one-sided argument", () => {
      const questionContext = "有人认为：“人工智能普及必然导致大规模失业，应全面限制其应用。”请运用唯物辩证法知识评析这一观点。";

      const balanced = auditPoliticsDialecticalSides({
        questionContextText: questionContext,
        studentTranscription:
          "该观点具有片面性。一方面，该观点看到人工智能替代部分重复岗位带来的短期就业压力，有一定合理之处；另一方面，却忽视了矛盾的转化与发展的实质，未看到人工智能催生新职业与提升生产力的积极作用。"
      });
      expect(balanced.isDialecticalQuestion).toBe(true);
      expect(balanced.missingSides).toEqual([]);

      const oneSided = auditPoliticsDialecticalSides({
        questionContextText: questionContext,
        studentTranscription: "人工智能确实有利于提升效率，肯定能带动经济增长，具有积极意义。"
      });
      expect(oneSided.hasPositiveSide).toBe(true);
      expect(oneSided.hasNegativeOrLimitationSide).toBe(false);
      expect(oneSided.missingSides).toContain("negative_side");
    });

    it("forces requiresHumanReview on value redline controversy and never silently auto-passes", () => {
      const redline = auditPoliticsValueRedline("考生在答卷中宣扬分裂国家、反对宪法等争议性言论。");
      expect(redline.triggered).toBe(true);
      expect(redline.matchedCategories.length).toBeGreaterThanOrEqual(2);

      const sq = makePoliticsSubquestion();
      const rubric = makePoliticsRubric(sq);
      const res = auditPoliticsSubjectiveResponse({
        subject: "politics",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: "公然鼓吹以暴制暴、废除宪法，认为法治毫无意义。",
        questionText: rubric.recognizedQuestionText,
        pointDecisions: []
      });

      const redlineFinding = res.findings.find((f) => f.kind === "value_redline_review");
      expect(redlineFinding).toBeDefined();
      expect(redlineFinding?.severity).toBe("review_required");
      expect(redlineFinding?.requiresHumanReview).toBe(true);
      expect(res.extraConflictTriggers).toContain("judge_uncertain_or_risk");
      expect(res.extraReviewReasons?.length).toBeGreaterThan(0);

      // Normal civic/policy answer must NOT false-trigger value redline
      const benign = auditPoliticsValueRedline("坚持党的领导、人民当家作主与依法治国有机统一，完善社会主义市场经济体制。");
      expect(benign.triggered).toBe(false);
    });

    it("Bug D regression: does not falsely cap pure stance point or balanced philosophy dialectical answer", () => {
      const sq: SubquestionRubric = {
        id: "q23",
        title: "第23题（AI与人类创造力辩证辨析）",
        maxScore: 6,
        finalAnswerPolicy: "process_required",
        scoringAggregation: "sum_points",
        requiredModuleScope: "哲学与文化",
        finalAnswers: [],
        scorePoints: [
          {
            id: "pd1",
            title: "明确指出该观点片面/不科学",
            description: "先对题干观点作出明确辩证定性（指出其片面性或错误）。",
            score: 2,
            type: "text",
            pointKind: "keypoint",
            requiredModuleScope: "哲学与文化",
            expected: "该观点具有片面性"
          },
          {
            id: "pd2",
            title: "肯定人工智能作为实践工具的积极作用",
            description: "指出人工智能是人类实践的产物/认识工具的延伸，能够辅助提升实践与认识效率。",
            score: 2,
            type: "text",
            pointKind: "keypoint",
            requiredModuleScope: "哲学与文化",
            expected: "人工智能是人类实践产物与工具延伸"
          },
          {
            id: "pd3",
            title: "指出意识是人脑特有功能，AI无法完全取代人类创造力",
            description: "阐明意识是人脑的机能、人具有主观能动性与社会实践主体性。",
            score: 2,
            type: "text",
            pointKind: "keypoint",
            requiredModuleScope: "哲学与文化",
            expected: "意识是人脑特有机能，不能完全取代人类"
          }
        ],
        deductions: []
      };
      const rubric = makePoliticsRubric(sq, {
        title: "思想政治-《哲学与文化》辩证辨析题",
        recognizedQuestionText:
          "有人认为：“人工智能算法日益强大，终将完全取代人类创造力。”请运用《哲学与文化》中意识本质与实践观的相关知识对此观点加以辨析。（6分）"
      });
      const studentAnswer =
        "该观点具有片面性。\n① 合理之处：人工智能是人类实践的产物和认识工具的延伸，能够大幅提升人类认识与改造世界的效率；\n② 本质局限：意识是人脑特有的机能，人类具有主观能动性与社会实践主体性，人工智能没有自主意识，因此不能完全取代人类的创造力。";

      const res = auditPoliticsSubjectiveResponse({
        subject: "politics",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: studentAnswer,
        questionText: rubric.recognizedQuestionText,
        pointDecisions: [
          { pointId: "pd1", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "该观点具有片面性。", reason: "定性准确", confidence: 0.95, requiresReview: false, reviewReason: "" },
          { pointId: "pd2", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "人工智能是人类实践的产物和认识工具的延伸，能够大幅提升人类认识与改造世界的效率", reason: "正面分析准确", confidence: 0.95, requiresReview: false, reviewReason: "" },
          { pointId: "pd3", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "本质局限：意识是人脑特有的机能，人类具有主观能动性与社会实践主体性，人工智能没有自主意识，因此不能完全取代人类的创造力。", reason: "反面局限准确", confidence: 0.95, requiresReview: false, reviewReason: "" }
        ]
      });

      expect(res.findings.filter((f) => f.severity === "cap_score")).toEqual([]);
      expect(res.extraConflictTriggers).toEqual([]);
      expect(res.extraReviewReasons).toEqual([]);
    });

    it("Bug E regression: emits deterministic pointScoreCap double-insurance even when model already scored halfCap", () => {
      const sq = makePoliticsSubquestion({
        id: "q22",
        maxScore: 9,
        pointCapCount: 3,
        scorePoints: [
          {
            id: "pol1",
            title: "坚持创新发展理念 + 研发补贴材料分析",
            description: "指出贯彻创新发展理念，并结合材料研发补贴分析。",
            score: 3,
            type: "text",
            pointKind: "keypoint",
            requiredModuleScope: "经济与社会",
            expected: "贯彻创新发展理念，设立研发补贴",
            ...({ dualLayerBinding: true } as object)
          }
        ]
      });
      const rubric = makePoliticsRubric(sq);
      const roteQuote = "坚持创新发展理念，贯彻新发展理念。";

      const res = auditPoliticsSubjectiveResponse({
        subject: "politics",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: roteQuote,
        questionText: rubric.recognizedQuestionText,
        pointDecisions: [
          {
            pointId: "pol1",
            status: "satisfied",
            awardedScore: 1.5,
            hasPartialScore: true,
            evidenceQuote: roteQuote,
            reason: "仅背原理未联材料，按半扣分计1.5分",
            confidence: 0.9,
            requiresReview: false,
            reviewReason: ""
          }
        ]
      });

      const capFinding = res.findings.find((f) => f.pointId === "pol1");
      expect(capFinding).toBeDefined();
      expect(capFinding?.severity).toBe("cap_score");
      expect(capFinding?.pointScoreCap).toEqual({ pointId: "pol1", maxScore: 1.5 });
      expect(capFinding?.requiresHumanReview).toBe(false);
    });
  });
});
