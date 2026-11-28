import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionRubric } from "../../../shared/types.js";
import { HISTORY_SUBJECT_PACK } from "../../../shared/subjectPacks/packs/history.js";
import {
  auditHistoricalChronologyConsistency,
  auditHistoryEssayStructure,
  auditHistorySubjectiveResponse,
  detectMaterialVerbatimCopy,
  historyVerifierPlugin,
  verifyHistoryAtomicAnswer
} from "./historyVerifier.js";

function makeBaseSubquestion(overrides: Partial<SubquestionRubric> = {}): SubquestionRubric {
  return {
    id: "q1",
    title: "（1）根据材料一并结合所学知识，概括并分析",
    maxScore: 6,
    finalAnswerPolicy: "process_required",
    finalAnswers: [],
    scoringAggregation: "any_k_cap",
    pointCapCount: 3,
    scorePoints: [
      {
        id: "p1",
        title: "据材料概括经济特征",
        description: "根据材料一概括农业与商业特征",
        score: 2,
        type: "text",
        expected: "商品经济发展，市镇兴起",
        pointKind: "keypoint",
        ...({ sourceRequirement: "from_material", antiVerbatimCopy: true } as object)
      },
      {
        id: "p2",
        title: "结合所学说明明清制度背景",
        description: "结合所学明清时期政治经济史实说明",
        score: 2,
        type: "text",
        expected: "明清废丞相设内阁与军机处，实行闭关自守政策",
        pointKind: "keypoint",
        requiredModuleScope: "明清时期",
        ...({ sourceRequirement: "from_knowledge" } as object)
      },
      {
        id: "p3",
        title: "结合所学说明明清赋税变革",
        description: "结合所学明清赋役改革",
        score: 2,
        type: "text",
        expected: "一条鞭法与摊丁入亩减轻人身控制",
        pointKind: "keypoint",
        requiredModuleScope: "明清时期",
        ...({ sourceRequirement: "from_knowledge" } as object)
      },
      {
        id: "p4",
        title: "结合所学说明商帮兴起",
        description: "结合所学明清长途贩运与商帮",
        score: 2,
        type: "text",
        expected: "晋商徽商等地域性商帮兴盛",
        pointKind: "keypoint",
        requiredModuleScope: "明清时期",
        ...({ sourceRequirement: "from_knowledge" } as object)
      }
    ],
    deductions: [],
    ...overrides
  };
}

function makeBaseRubric(subquestion: SubquestionRubric, overrides: Partial<Rubric> = {}): Rubric {
  return {
    title: "17.明清经济变迁材料解析",
    recognizedQuestionText: [
      "材料一：江南地区棉纺织业与丝织业高度繁荣，专业市镇星罗棋布，大量农产品投入市场交换，长途贩运贸易突破地域限制，白银逐渐成为普遍流通的货币。",
      "（1）根据材料一并结合所学知识，概括江南经济特征并指出明清制度背景。（6分，任答3点即可）"
    ].join("\n"),
    version: 1,
    status: "saved",
    questionType: "large",
    subject: "history",
    gradeLevel: "high",
    gradingParadigm: "point_matching",
    totalScore: subquestion.maxScore,
    subquestions: [subquestion],
    warnings: [],
    ...overrides
  };
}

describe("HISTORY_SUBJECT_PACK & historyVerifierPlugin", () => {
  it("exposes valid pika_v1 history subject pack metadata", () => {
    expect(HISTORY_SUBJECT_PACK.id).toBe("history");
    expect(HISTORY_SUBJECT_PACK.packVersion).toBe("pika_v1");
    expect(HISTORY_SUBJECT_PACK.supportedParadigms).toEqual([
      "atomic_blank",
      "point_matching",
      "rubric_band_essay"
    ]);
    expect(HISTORY_SUBJECT_PACK.curriculumModules?.length).toBeGreaterThanOrEqual(10);
    expect(HISTORY_SUBJECT_PACK.confusableCharacters?.length).toBeGreaterThan(5);
    expect(historyVerifierPlugin.subject).toBe("history");
  });

  describe("verifyHistoryAtomicAnswer", () => {
    it("matches and rejects standard choice answers", () => {
      const sq = makeBaseSubquestion({
        id: "c1",
        maxScore: 3,
        finalAnswers: [{ expression: "B" }]
      });
      const ok = verifyHistoryAtomicAnswer({
        subject: "history",
        gradingParadigm: "atomic_blank",
        studentExpr: "B",
        rules: sq.finalAnswers,
        subquestion: sq
      });
      expect(ok?.summary.effectiveMatchStatus).toBe("equivalent");

      const wrong = verifyHistoryAtomicAnswer({
        subject: "history",
        gradingParadigm: "atomic_blank",
        studentExpr: "D",
        rules: sq.finalAnswers,
        subquestion: sq
      });
      expect(wrong?.summary.effectiveMatchStatus).toBe("contradictory");
    });

    it("deterministically vetoes confusable historical proper-noun typos", () => {
      const sq = makeBaseSubquestion({
        id: "b1",
        maxScore: 2,
        finalAnswers: [{ expression: "戊戌变法" }]
      });
      const vetoed = verifyHistoryAtomicAnswer({
        subject: "history",
        gradingParadigm: "atomic_blank",
        studentExpr: "戊戍变法",
        rules: sq.finalAnswers,
        subquestion: sq
      });
      expect(vetoed?.summary.effectiveMatchStatus).toBe("contradictory");
      expect(vetoed?.vetoReason).toContain("戊戍");
      expect(vetoed?.vetoReason).toContain("戊戌");
      expect(vetoed?.extraConflictTriggers).toContain("score_sensitive_ambiguity");
    });
  });

  describe("from_material anti-verbatim-copy detection", () => {
    const material =
      "江南地区棉纺织业与丝织业高度繁荣，专业市镇星罗棋布，大量农产品投入市场交换，长途贩运贸易突破地域限制，白银逐渐成为普遍流通的货币。";

    it("flags severe mechanical verbatim copying of source material", () => {
      const copied =
        "江南地区棉纺织业与丝织业高度繁荣，专业市镇星罗棋布，大量农产品投入市场交换，长途贩运贸易突破地域限制。";
      const audit = detectMaterialVerbatimCopy(copied, material);
      expect(audit.isVerbatimCopy).toBe(true);
      expect(audit.severity).toBe("severe");
      expect(audit.longestContiguousChars).toBeGreaterThanOrEqual(20);
      expect(audit.ngramContainment).toBeGreaterThan(0.75);
    });

    it("allows legitimate concise abstraction and paraphrase without false positive", () => {
      const paraphrased = "手工业专业化程度提升，商业市镇兴起，农产品商品化加速且货币白银化趋势明显。";
      const audit = detectMaterialVerbatimCopy(paraphrased, material);
      expect(audit.isVerbatimCopy).toBe(false);
      expect(audit.severity).toBe("none");
    });

    it("caps satisfied from_material point when student mechanically copies material", () => {
      const sq = makeBaseSubquestion();
      const rubric = makeBaseRubric(sq);
      const copiedQuote =
        "江南地区棉纺织业与丝织业高度繁荣，专业市镇星罗棋布，大量农产品投入市场交换，长途贩运贸易突破地域限制";
      const res = auditHistorySubjectiveResponse({
        subject: "history",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: `${copiedQuote}。明清时期推行一条鞭法与摊丁入亩。`,
        questionText: rubric.recognizedQuestionText,
        pointDecisions: [
          {
            pointId: "p1",
            status: "satisfied",
            awardedScore: 2,
            hasPartialScore: false,
            evidenceQuote: copiedQuote,
            reason: "写出市镇与商品交换",
            confidence: 0.9,
            requiresReview: false,
            reviewReason: ""
          }
        ]
      });

      const copyFinding = res.findings.find((f) => f.kind === "verbatim_copy_warning");
      expect(copyFinding).toBeDefined();
      expect(copyFinding?.severity).toBe("cap_score");
      expect(copyFinding?.pointScoreCap).toEqual({ pointId: "p1", maxScore: 1 });
      expect(copyFinding?.requiresHumanReview).toBe(true);
    });
  });

  describe("from_knowledge chronology & dynasty consistency", () => {
    it("catches cross-dynasty anachronism (Tang institutions cited for Ming-Qing)", () => {
      const res = auditHistoricalChronologyConsistency({
        targetScopeText: "明清时期 制度背景",
        studentEvidenceText: "唐代实行三省六部制与租庸调制，加强了中央集权。"
      });
      expect(res.consistent).toBe(false);
      expect(res.reason).toContain("时空朝代错位");
    });

    it("catches fine-grained modern event anachronism (洋务运动 vs 戊戌变法)", () => {
      const res = auditHistoricalChronologyConsistency({
        targetScopeText: "结合所学说明戊戌变法的主要内容",
        studentEvidenceText: "洋务运动主张中体西用，创办江南制造总局与轮船招商局。"
      });
      expect(res.consistent).toBe(false);
      expect(res.reason).toContain("张冠李戴");
    });

    it("caps from_knowledge point to 0 when student cites wrong dynasty", () => {
      const sq = makeBaseSubquestion();
      const rubric = makeBaseRubric(sq);
      const res = auditHistorySubjectiveResponse({
        subject: "history",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: "手工业专业化与白银货币化明显；唐朝设立三省六部制并推行两税法。",
        questionText: rubric.recognizedQuestionText,
        pointDecisions: [
          {
            pointId: "p2",
            status: "satisfied",
            awardedScore: 2,
            hasPartialScore: false,
            evidenceQuote: "唐朝设立三省六部制并推行两税法",
            reason: "提及中央官制",
            confidence: 0.85,
            requiresReview: false,
            reviewReason: ""
          }
        ]
      });
      const boundaryFinding = res.findings.find((f) => f.kind === "module_boundary_violation");
      expect(boundaryFinding).toBeDefined();
      expect(boundaryFinding?.pointScoreCap).toEqual({ pointId: "p2", maxScore: 0 });
      expect(boundaryFinding?.requiresHumanReview).toBe(true);
    });
  });

  describe("any_k_cap and quote hallucination audit", () => {
    it("emits any_k_cap audit note when awarded points exceed pointCapCount and catches hallucinated quote", () => {
      const sq = makeBaseSubquestion();
      const rubric = makeBaseRubric(sq);
      const res = auditHistorySubjectiveResponse({
        subject: "history",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: "商业市镇兴起，明清设立内阁与军机处，实行一条鞭法，商帮活跃。",
        questionText: rubric.recognizedQuestionText,
        pointDecisions: [
          { pointId: "p1", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "商业市镇兴起", reason: "对", confidence: 0.9, requiresReview: false, reviewReason: "" },
          { pointId: "p2", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "明清设立内阁与军机处", reason: "对", confidence: 0.9, requiresReview: false, reviewReason: "" },
          { pointId: "p3", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "实行一条鞭法", reason: "对", confidence: 0.9, requiresReview: false, reviewReason: "" },
          { pointId: "p4", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "清政府开放五口通商促进近代金融转型", reason: "幻觉引文", confidence: 0.9, requiresReview: false, reviewReason: "" }
        ]
      });
      expect(res.findings.some((f) => f.reason.includes("any_k_cap"))).toBe(true);
      expect(res.findings.some((f) => f.kind === "keypoint_hallucination" && f.pointId === "p4")).toBe(true);
      expect(res.extraConflictTriggers).toContain("keypoint_hallucination_audit");
    });
  });

  describe("12-point History Essay (小论文) structural gate", () => {
    function makeEssayFixture() {
      const sq: SubquestionRubric = {
        id: "essay1",
        title: "拟定论题并结合中外史实进行阐述（12分）",
        maxScore: 12,
        finalAnswerPolicy: "process_required",
        finalAnswers: [],
        scoringAggregation: "band_matrix",
        bandDefinitions: [
          { bandId: "band_1", label: "一档", minScore: 10, maxScore: 12, criteriaSummary: "论题明确、史论结合充分、逻辑严密" },
          { bandId: "band_2", label: "二档", minScore: 7, maxScore: 9, criteriaSummary: "论题较明确、有一定史实阐释" },
          { bandId: "band_3", label: "三档", minScore: 0, maxScore: 6, criteriaSummary: "无论题或史实单薄" }
        ],
        scorePoints: [
          { id: "thesis", title: "论题明确度", description: "明确可辩护中心判断", score: 2, type: "text", expected: "明确论题", pointKind: "rubric_dimension" },
          { id: "arg", title: "史论结合论证", description: "多维史实+因果分析", score: 8, type: "text", expected: "至少两例史实结合论题阐释", pointKind: "rubric_dimension" },
          { id: "concl", title: "总结升华", description: "首尾呼应并升华规律", score: 2, type: "text", expected: "结论升华", pointKind: "rubric_dimension" }
        ],
        deductions: []
      };
      const rubric = makeBaseRubric(sq, {
        title: "20.中外制度演变历史小论文",
        gradingParadigm: "rubric_band_essay",
        recognizedQuestionText: "阅读材料，自拟论题并结合所学中外历史知识进行论述。（12分）"
      });
      return { sq, rubric };
    }

    it("passes a complete 3-part history essay with explicit thesis, multi-era evidence-analysis, and elevated conclusion", () => {
      const goodEssay = [
        "论题：制度创新与经济转型相互促进，推动古代与近代社会结构深刻演变。",
        "中国宋代打破市坊界限并出现交子，商品经济繁荣促使政府调整财政与商业管理机制，从而推动了城市社会转型；明清时期推行一条鞭法与摊丁入亩，赋役折银顺应了白银货币化趋势，进一步减轻了对农民的人身控制，促进了区域商帮发展。",
        "在近代世界，英国经过光荣革命颁布权利法案确立君主立宪政体，为第一次工业革命和工厂制的扩展提供了稳定的制度保障，进而加速了世界市场形成。",
        "综上所述，顺应生产力发展要求的制度变革不仅是时代矛盾的产物，更为社会持续进步奠定根基，今天推进中国式现代化仍须坚持深化改革与制度创新。"
      ].join("\n");

      const audit = auditHistoryEssayStructure(goodEssay, 12);
      expect(audit.hasExplicitThesis).toBe(true);
      expect(audit.historicalFactAnchors.length).toBeGreaterThanOrEqual(4);
      expect(audit.analysisConnectorCount).toBeGreaterThanOrEqual(3);
      expect(audit.hasConclusion).toBe(true);
      expect(audit.conclusionRepeatsThesis).toBe(false);
      expect(audit.recommendedCapScore).toBeUndefined();
    });

    it("caps essay score when explicit thesis is missing", () => {
      const { sq, rubric } = makeEssayFixture();
      const noThesisEssay = [
        "唐朝实行科举制与三省六部制，推动了文化教育发展。宋朝出现程朱理学与交子，商业繁盛。明清设立军机处并推行一条鞭法，白银广泛流通。因此古代制度不断演进。",
        "综上所述，历史发展呈现出复杂多样的演进轨迹，值得深入研究。"
      ].join("\n");

      const res = auditHistorySubjectiveResponse({
        subject: "history",
        gradingParadigm: "rubric_band_essay",
        subquestion: sq,
        rubric,
        studentTranscription: noThesisEssay,
        pointDecisions: [
          { pointId: "thesis", status: "not_present", awardedScore: 0, hasPartialScore: false, evidenceQuote: "", reason: "未拟定论题", confidence: 0.9, requiresReview: false, reviewReason: "" },
          { pointId: "arg", status: "satisfied", awardedScore: 7, hasPartialScore: false, evidenceQuote: "唐朝实行科举制", reason: "史实较多", confidence: 0.85, requiresReview: false, reviewReason: "" },
          { pointId: "concl", status: "satisfied", awardedScore: 1, hasPartialScore: true, evidenceQuote: "综上所述", reason: "有结尾", confidence: 0.8, requiresReview: false, reviewReason: "" }
        ],
        bandAssessment: { selectedBandId: "band_1", estimatedWordCount: 100 }
      });

      const capFinding = res.findings.find((f) => f.severity === "cap_score" && f.capMaxScore !== undefined);
      expect(capFinding).toBeDefined();
      expect(capFinding?.capMaxScore).toBeLessThanOrEqual(6);
      // Also flags band_score_inconsistency (selected band_1 10-12 vs rawTotal 8)
      expect(res.extraConflictTriggers).toContain("band_score_inconsistency");
    });

    it("caps vague topic-only titles and pure fact listings without analysis", () => {
      const vagueEssay = [
        "论题：论中西方交流",
        "西汉开辟丝绸之路，唐朝长安商旅云集，宋元海上贸易兴盛，明朝郑和下西洋，新航路开辟后世界连成整体。"
      ].join("\n");
      const audit = auditHistoryEssayStructure(vagueEssay, 12);
      expect(audit.thesisIsVagueTopicOnly).toBe(true);
      expect(audit.issues.some((i) => i.code === "vague_thesis")).toBe(true);
      expect(audit.issues.some((i) => i.code === "pure_facts_no_analysis")).toBe(true);
      expect(audit.recommendedCapScore).toBeLessThanOrEqual(6);
    });

    it("detects mechanically repeated conclusion and caps conclusion elevation credit", () => {
      const { sq, rubric } = makeEssayFixture();
      const thesis = "制度创新推动了古代中国与近代欧洲社会经济转型发展";
      const repetitiveEssay = [
        `论题：${thesis}。`,
        "秦汉推行郡县制，因此加强了中央对地方治理并促进统一市场形成；英国光荣革命后颁布权利法案，从而为第一次工业革命提供制度前提。",
        `综上所述，${thesis}。`
      ].join("\n");
      const audit = auditHistoryEssayStructure(repetitiveEssay, 12);
      expect(audit.conclusionRepeatsThesis).toBe(true);

      const res = auditHistorySubjectiveResponse({
        subject: "history",
        gradingParadigm: "rubric_band_essay",
        subquestion: sq,
        rubric,
        studentTranscription: repetitiveEssay,
        pointDecisions: [
          { pointId: "thesis", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: thesis, reason: "明确", confidence: 0.9, requiresReview: false, reviewReason: "" },
          { pointId: "arg", status: "satisfied", awardedScore: 7, hasPartialScore: false, evidenceQuote: "秦汉推行郡县制", reason: "史论结合", confidence: 0.9, requiresReview: false, reviewReason: "" },
          { pointId: "concl", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: `综上所述，${thesis}`, reason: "有结论", confidence: 0.9, requiresReview: false, reviewReason: "" }
        ]
      });
      const conclFinding = res.findings.find((f) => f.pointId === "concl");
      expect(conclFinding?.pointScoreCap).toEqual({ pointId: "concl", maxScore: 1 });
    });

    it("Bug F regression: does not misparse parenthetical examples in open history essay as single-dynasty wall or trigger word_count_threshold_audit without word rule", () => {
      const sq: SubquestionRubric = {
        id: "q21",
        title: "第21题（历史小论文）",
        maxScore: 12,
        finalAnswerPolicy: "process_required",
        finalAnswers: [],
        scoringAggregation: "band_matrix",
        globalDeductions: [],
        bandDefinitions: [
          { bandId: "band_1", label: "一等（10-12分）", minScore: 10, maxScore: 12, criteriaSummary: "论题明确、史论结合充分" }
        ],
        scorePoints: [
          { id: "d_thesis", title: "论题明确度", description: "形成清晰可辩护判断句。", score: 2, type: "text", expected: "明确论题", pointKind: "rubric_dimension" },
          {
            id: "d_arg",
            title: "多维史论结合阐述",
            description: "至少两项准确古代史实（如汉代张骞通西域、唐代玄奘/鉴真或造纸术西传）并紧扣论题展开因果阐释。",
            score: 8,
            type: "text",
            expected: "两例及以上准确史实与紧扣论题的深度阐释",
            pointKind: "rubric_dimension"
          },
          { id: "d_concl", title: "总结与规律升华", description: "首尾呼应并提炼规律。", score: 2, type: "text", expected: "总结升华", pointKind: "rubric_dimension" }
        ],
        deductions: []
      };
      const rubric = makeBaseRubric(sq, {
        title: "历史-开放性历史小论文",
        gradingParadigm: "rubric_band_essay",
        recognizedQuestionText: "围绕“丝绸之路与中外文明互鉴”主题，自拟一个明确论题，并结合中国古代史至少两个具体史实予以阐述。（12分）"
      });
      const essay199Chars = [
        "论题：丝绸之路推动了东西方物质与精神文明的双向互鉴。",
        "阐述：汉代张骞通西域开辟陆上丝绸之路后，中国的丝绸、铁器与凿井技术传入西域，而西域的葡萄、苜蓿、汗血马与乐舞传入中原，极大丰富了双方社会生活与农业经济。唐宋时期，随着陆海丝路繁荣，玄奘西行求法促进佛教艺术与中国传统文化融合，中国四大发明中的造纸术、指南针亦外传欧亚，推动世界文明进程。",
        "总之，丝绸之路不仅是商贸通道，更是文明交流互鉴、共同发展的历史纽带。"
      ].join("\n");

      const res = auditHistorySubjectiveResponse({
        subject: "history",
        gradingParadigm: "rubric_band_essay",
        subquestion: sq,
        rubric,
        studentTranscription: essay199Chars,
        questionText: rubric.recognizedQuestionText,
        pointDecisions: [
          { pointId: "d_thesis", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "论题：丝绸之路推动了东西方物质与精神文明的双向互鉴。", reason: "论题明确", confidence: 0.95, requiresReview: false, reviewReason: "" },
          { pointId: "d_arg", status: "satisfied", awardedScore: 7, hasPartialScore: true, evidenceQuote: "汉代张骞通西域开辟陆上丝绸之路后，中国的丝绸、铁器与凿井技术传入西域", reason: "双维史论结合", confidence: 0.95, requiresReview: false, reviewReason: "" },
          { pointId: "d_concl", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "总之，丝绸之路不仅是商贸通道，更是文明交流互鉴、共同发展的历史纽带。", reason: "升华恰当", confidence: 0.95, requiresReview: false, reviewReason: "" }
        ],
        bandAssessment: { selectedBandId: "band_1", estimatedWordCount: 199 }
      });

      expect(res.findings.some((f) => f.kind === "module_boundary_violation")).toBe(false);
      expect(res.findings.some((f) => f.kind === "word_count_boundary")).toBe(false);
      expect(res.extraConflictTriggers).toEqual([]);
      expect(res.extraReviewReasons).toEqual([]);

      // When rubric DOES declare an explicit word_count_shortfall rule, boundary audit still triggers
      const withWordRuleSq: SubquestionRubric = {
        ...sq,
        globalDeductions: [
          { id: "wc", kind: "word_count_shortfall", description: "不少于200字", params: { minWords: 200 } }
        ]
      };
      const resWithRule = auditHistorySubjectiveResponse({
        subject: "history",
        gradingParadigm: "rubric_band_essay",
        subquestion: withWordRuleSq,
        rubric: makeBaseRubric(withWordRuleSq, { gradingParadigm: "rubric_band_essay" }),
        studentTranscription: essay199Chars,
        questionText: rubric.recognizedQuestionText,
        pointDecisions: []
      });
      expect(resWithRule.extraConflictTriggers).toContain("word_count_threshold_audit");
    });
  });
});
