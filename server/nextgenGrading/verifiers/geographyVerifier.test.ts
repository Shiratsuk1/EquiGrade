import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionRubric } from "../../../shared/types.js";
import { GEOGRAPHY_SUBJECT_PACK } from "../../../shared/subjectPacks/packs/geography.js";
import {
  auditGeographyCausalChain,
  auditGeographyDiagramChecklist,
  auditGeographyRegionalAnchoring,
  auditGeographySubjectiveResponse,
  geographyVerifierPlugin,
  parseGeoCoordinate,
  parseGeoRangeInterval,
  parseGeoZoneTime,
  verifyGeoCoordinate,
  verifyGeoRangeInterval,
  verifyGeoZoneTime,
  verifyGeographyAtomicAnswer,
  verifySolarAltitude
} from "./geographyVerifier.js";

function makeGeoSubquestion(overrides: Partial<SubquestionRubric> = {}): SubquestionRubric {
  return {
    id: "g1",
    title: "（1）读图填空",
    maxScore: 2,
    finalAnswerPolicy: "full_credit",
    finalAnswers: [],
    scorePoints: [
      {
        id: "p1",
        title: "结果",
        description: "填出正确地理数值",
        score: 2,
        type: "result",
        expected: ""
      }
    ],
    deductions: [],
    ...overrides
  };
}

function makeGeoRubric(sq: SubquestionRubric, overrides: Partial<Rubric> = {}): Rubric {
  return {
    title: "19.区域自然与人文地理综合",
    recognizedQuestionText: "阅读某区域等高线地形图，回答下列问题。",
    version: 1,
    status: "saved",
    questionType: "large",
    subject: "geography",
    gradeLevel: "high",
    gradingParadigm: "point_matching",
    totalScore: sq.maxScore,
    subquestions: [sq],
    warnings: [],
    ...overrides
  };
}

describe("GEOGRAPHY_SUBJECT_PACK & geographyVerifierPlugin", () => {
  it("exposes valid pika_v1 geography pack metadata", () => {
    expect(GEOGRAPHY_SUBJECT_PACK.id).toBe("geography");
    expect(GEOGRAPHY_SUBJECT_PACK.packVersion).toBe("pika_v1");
    expect(GEOGRAPHY_SUBJECT_PACK.verifierPolicy.supportsIntervalAndSet).toBe(true);
    expect(GEOGRAPHY_SUBJECT_PACK.diagramKeywords?.includes("等高线")).toBe(true);
    expect(GEOGRAPHY_SUBJECT_PACK.diagramKeywords?.includes("洋流")).toBe(true);
    expect(geographyVerifierPlugin.subject).toBe("geography");
  });

  describe("Latitude / Longitude mandatory E/W/N/S verification", () => {
    it("equates equivalent coordinate formats including DMS, Chinese labels, and tagged order swap", () => {
      const rules = [{ expression: "(30°N, 120°E)" }];
      expect(verifyGeoCoordinate("北纬30°，东经120°", rules)?.status).toBe("equivalent");
      expect(verifyGeoCoordinate("120°E, 30°N", rules)?.status).toBe("equivalent");
      expect(verifyGeoCoordinate("(30°00'N, 120°00'E)", rules)?.status).toBe("equivalent");

      const dmsRules = [{ expression: "23.5°N" }];
      expect(verifyGeoCoordinate("23°30'N", dmsRules)?.status).toBe("equivalent");
      expect(verifyGeoCoordinate("北纬23度30分", dmsRules)?.status).toBe("equivalent");
    });

    it("deterministically rejects missing E/W/N/S direction on non-0/180 coordinates", () => {
      const rules = [{ expression: "30°N" }];
      const missingDir = verifyGeoCoordinate("30°", rules);
      expect(missingDir?.status).toBe("contradictory");
      expect(missingDir?.vetoReason).toContain("缺少经纬度方向标识");

      const pairMissing = verifyGeoCoordinate("(30°, 120°)", [{ expression: "(30°N, 120°E)" }]);
      expect(pairMissing?.status).toBe("contradictory");
      expect(pairMissing?.vetoReason).toContain("E/W/N/S");
    });

    it("detects inverted hemisphere/longitude direction as sign_inverted", () => {
      const invertedLat = verifyGeoCoordinate("30°S", [{ expression: "30°N" }]);
      expect(invertedLat?.status).toBe("contradictory");
      expect(invertedLat?.valueRelation).toBe("sign_inverted");

      const invertedLon = verifyGeoCoordinate("120°W", [{ expression: "120°E" }]);
      expect(invertedLon?.status).toBe("contradictory");
      expect(invertedLon?.valueRelation).toBe("sign_inverted");
    });

    it("allows neutral 0° equator / prime meridian and 180° without direction letter", () => {
      expect(parseGeoCoordinate("0°")?.items[0]?.decimalDegrees).toBe(0);
      expect(verifyGeoCoordinate("0°, 180°", [{ expression: "(0°N, 180°E)" }])?.status).toBe("equivalent");
    });
  });

  describe("Zone time format equivalence", () => {
    it("equates 14:00, 14时, 下午2时, 下午2点整, 2:00 PM, and 北京时间14:00", () => {
      const rules = [{ expression: "14:00" }];
      expect(verifyGeoZoneTime("14时", rules)?.status).toBe("equivalent");
      expect(verifyGeoZoneTime("14点整", rules)?.status).toBe("equivalent");
      expect(verifyGeoZoneTime("下午2时", rules)?.status).toBe("equivalent");
      expect(verifyGeoZoneTime("下午2:00", rules)?.status).toBe("equivalent");
      expect(verifyGeoZoneTime("2:00 PM", rules)?.status).toBe("equivalent");
      expect(verifyGeoZoneTime("北京时间 14时00分", rules)?.status).toBe("equivalent");
      expect(verifyGeoZoneTime("15:00", rules)?.status).toBe("contradictory");
    });

    it("handles half-hour formats and enforces date / day-offset consistency", () => {
      expect(verifyGeoZoneTime("下午2点半", [{ expression: "14:30" }])?.status).toBe("equivalent");
      expect(parseGeoZoneTime("次日8时")?.dayOffset).toBe(1);

      expect(verifyGeoZoneTime("次日8:00", [{ expression: "次日08时" }])?.status).toBe("equivalent");
      expect(verifyGeoZoneTime("08:00", [{ expression: "次日08:00" }])?.status).toBe("contradictory");
      expect(verifyGeoZoneTime("5月2日14:00", [{ expression: "5月1日14:00" }])?.status).toBe("contradictory");
    });
  });

  describe("Relative elevation difference interval & solar altitude angle", () => {
    it("equates open interval forms with unit scaling and rejects endpoint mismatches", () => {
      const rules = [{ expression: "(400, 600)", unit: "m" }];
      expect(verifyGeoRangeInterval("400~600m", rules)?.status).toBe("equivalent");
      expect(verifyGeoRangeInterval("400-600米", rules)?.status).toBe("equivalent");
      expect(verifyGeoRangeInterval("400<ΔH<600", rules)?.status).toBe("equivalent");
      expect(verifyGeoRangeInterval("大于400米小于600米", rules)?.status).toBe("equivalent");
      expect(verifyGeoRangeInterval("(0.4, 0.6)km", rules)?.status).toBe("equivalent");

      // Closed vs open endpoint mismatch must be rejected
      expect(verifyGeoRangeInterval("[400, 600]m", rules)?.status).toBe("contradictory");
      expect(verifyGeoRangeInterval("(300, 500)m", rules)?.status).toBe("contradictory");
      expect(parseGeoRangeInterval("(400, 600)m")?.canonicalUnit).toBe("m");
    });

    it("verifies solar altitude angles, flags out-of-range >90°, and notes 23°26' vs 23.5° convention delta", () => {
      const rules = [{ expression: "66.5°" }];
      expect(verifySolarAltitude("66°30'", rules, "求正午太阳高度角")?.status).toBe("equivalent");
      expect(verifySolarAltitude("H=66.5°", rules, "求正午太阳高度角")?.status).toBe("equivalent");

      const outOfRange = verifySolarAltitude("105°", rules, "求正午太阳高度角");
      expect(outOfRange?.status).toBe("contradictory");
      expect(outOfRange?.vetoReason).toContain("物理越界");

      const obliquityDelta = verifySolarAltitude("66°34'", rules, "求冬至日正午太阳高度角");
      expect(obliquityDelta?.status).toBe("convention_unclear");
      expect(obliquityDelta?.advisoryNotes?.[0]).toContain("23°26'");
    });

    it("vetoes confusable geography terminology typos via verifyGeographyAtomicAnswer", () => {
      const sq = makeGeoSubquestion({
        id: "term1",
        finalAnswers: [{ expression: "冲积扇" }]
      });
      const res = verifyGeographyAtomicAnswer({
        subject: "geography",
        gradingParadigm: "atomic_blank",
        studentExpr: "冲击扇",
        rules: sq.finalAnswers,
        subquestion: sq
      });
      expect(res?.summary.effectiveMatchStatus).toBe("contradictory");
      expect(res?.vetoReason).toContain("冲击扇");
      expect(res?.vetoReason).toContain("冲积扇");
    });
  });

  describe("Subjective audits: causal chain, regional anchoring, and visual diagram checklist", () => {
    it("distinguishes complete physical-geography causal chains from bare conclusions", () => {
      const complete = auditGeographyCausalChain(
        "湿润气流受山地迎风坡阻挡被迫抬升，气温降低水汽冷却凝结，从而导致地形雨降水丰沛。"
      );
      expect(complete.isCompleteChain).toBe(true);

      const incomplete = auditGeographyCausalChain("降水多。");
      expect(incomplete.isCompleteChain).toBe(false);
    });

    it("catches generic universal location templates and direct regional environmental contradictions", () => {
      const aridStem =
        "读塔里木盆地荒漠绿洲区域等高线与铁路分布图，分析该区域特色瓜果产业发展的有利区位条件。";

      const contradicted = auditGeographyRegionalAnchoring({
        questionText: aridStem,
        studentTranscription: "该地区降水丰富、水网密布、气候湿润，交通便利，市场广阔。"
      });
      expect(contradicted.environmentalContradictions.length).toBeGreaterThan(0);

      const genericOnly = auditGeographyRegionalAnchoring({
        questionText: aridStem,
        studentTranscription: "交通便利，市场广阔，政策支持，劳动力丰富，科技发达。"
      });
      expect(genericOnly.usesGenericTemplateOnly).toBe(true);

      const anchored = auditGeographyRegionalAnchoring({
        questionText: aridStem,
        studentTranscription: "读图可知绿洲位于塔里木盆地边缘，光照充足昼夜温差大，沿铁路线外运便利。"
      });
      expect(anchored.usesGenericTemplateOnly).toBe(false);
      expect(anchored.environmentalContradictions).toEqual([]);

      // Integration test through auditGeographySubjectiveResponse
      const sq = makeGeoSubquestion({
        id: "hum1",
        title: "分析该区域特色农业区位条件",
        maxScore: 6,
        finalAnswerPolicy: "process_required",
        scorePoints: [
          { id: "p1", title: "气候光照条件", description: "结合荒漠区光照温差", score: 3, type: "text", expected: "光照充足温差大" },
          { id: "p2", title: "水源与交通", description: "冰雪融水与铁路", score: 3, type: "text", expected: "绿洲灌溉与铁路外运" }
        ]
      });
      const rubric = makeGeoRubric(sq, { recognizedQuestionText: aridStem });
      const auditRes = auditGeographySubjectiveResponse({
        subject: "geography",
        gradingParadigm: "point_matching",
        subquestion: sq,
        rubric,
        studentTranscription: "该区域降水丰富、河网密布，市场广阔，政策支持。",
        questionText: aridStem,
        pointDecisions: [
          { pointId: "p1", status: "satisfied", awardedScore: 3, hasPartialScore: false, evidenceQuote: "降水丰富、河网密布", reason: "答气候", confidence: 0.8, requiresReview: false, reviewReason: "" }
        ]
      });
      const capFinding = auditRes.findings.find((f) => f.severity === "cap_score");
      expect(capFinding).toBeDefined();
      expect(capFinding?.capMaxScore).toBe(3);
      expect(capFinding?.requiresHumanReview).toBe(true);
    });

    it("audits geography visual diagram checklists for isolines, profiles, and flow/wind arrows", () => {
      const isolineComplete = auditGeographyDiagramChecklist({
        contextText: "补绘图中500米等高线",
        diagramObservationText: "等高线在山谷处向高处弯曲（凸高为低），标注数值500米符合等高距，曲线平滑闭合且不相交。"
      });
      expect(isolineComplete.subtype).toBe("isoline");
      expect(isolineComplete.missingElements).toEqual([]);

      const profileIncomplete = auditGeographyDiagramChecklist({
        contextText: "绘制AB两点间地形剖面图",
        diagramObservationText: "画了一条起伏折线。"
      });
      expect(profileIncomplete.subtype).toBe("profile");
      expect(profileIncomplete.missingElements.length).toBeGreaterThanOrEqual(2);

      const sq = makeGeoSubquestion({
        id: "diag1",
        title: "在图中用箭头画出冬季北印度洋洋流流向与季风风向",
        maxScore: 4,
        finalAnswerPolicy: "process_required",
        scorePoints: [
          { id: "d1", title: "风向洋流箭头", description: "绘出逆时针洋流与东北季风", score: 4, type: "text", expected: "箭头方向与图例正确", pointKind: "diagram_feature" }
        ]
      });
      const rubric = makeGeoRubric(sq, { gradingParadigm: "visual_diagram" });
      const missingRes = auditGeographySubjectiveResponse({
        subject: "geography",
        gradingParadigm: "visual_diagram",
        subquestion: sq,
        rubric,
        studentTranscription: "仅在海区画了一条无箭头的弧线。",
        questionText: sq.title,
        pointDecisions: []
      });
      expect(missingRes.findings.some((f) => f.kind === "diagram_feature_missing")).toBe(true);
      expect(missingRes.extraConflictTriggers).toContain("judge_uncertain_or_risk");
    });

    it("Round 2 regression: classifies wind/force arrows on isobar base map as flow_arrow (not isoline) with zero false review", () => {
      const windIsobarContext =
        "下图为北半球近地面等压线分布图（上方等压线为 1020 hPa，下方等压线为 1010 hPa）。请在 A 点画出水平气压梯度力（虚线箭头 F1）与近地面风向（实线箭头）。";
      const windAudit = auditGeographyDiagramChecklist({
        contextText: windIsobarContext,
        diagramObservationText:
          "过 A 点画出了垂直等压线指向低压的虚线箭头 F1（竖直向下），并画出向右偏转的实线风向箭头（斜向左下方）。"
      });
      expect(windAudit.subtype).toBe("flow_arrow");
      expect(windAudit.missingElements).toEqual([]);

      const profileContourAudit = auditGeographyDiagramChecklist({
        contextText: "根据等高线地形图绘制 AB 两点间的地形剖面图",
        diagramObservationText: "起点终点高程准确，山峰鞍部极值位置正确，坡度陡缓平滑曲线自然。"
      });
      expect(profileContourAudit.subtype).toBe("profile");
      expect(profileContourAudit.missingElements).toEqual([]);

      const riverContourAudit = auditGeographyDiagramChecklist({
        contextText: "在等高线地形图中画出山谷处的河流流向箭头",
        diagramObservationText: "沿山谷线画出了指向低处的流向箭头。"
      });
      expect(riverContourAudit.subtype).toBe("flow_arrow");
      expect(riverContourAudit.missingElements).toEqual([]);
    });
  });
});
