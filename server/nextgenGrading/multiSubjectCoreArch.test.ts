import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { assembleNextGenSystemPrompt, getBuiltInSystemPrompt } from "../../shared/modelPrompts.js";
import {
  BIOLOGY_SUBJECT_PACK,
  CHEMISTRY_SUBJECT_PACK,
  CHINESE_SUBJECT_PACK,
  ENGLISH_SUBJECT_PACK,
  GEOGRAPHY_SUBJECT_PACK,
  HISTORY_SUBJECT_PACK,
  MATH_SUBJECT_PACK,
  PHYSICS_SUBJECT_PACK,
  POLITICS_SUBJECT_PACK,
  SUBJECT_IDS,
  getSubjectPack,
  listSubjectPacks,
  registerSubjectPack,
  resetSubjectPackRegistryForTests
} from "../../shared/subjectPacks.js";
import type { AnswerEvidence, PikaSubjectPack, Rubric } from "../../shared/types.js";
import { calculateGrade } from "../gradingEngine.js";
import {
  assertRubricIntegrity,
  multiSubjectRubricGenerationJsonSchema,
  multiSubjectRubricJsonSchema,
  rubricGenerationSchema,
  rubricSchema
} from "../schemas.js";
import { buildDeduplicatedActiveTranscription } from "./index.js";
import {
  computeQuoteOverlapRatio,
  detectBandScoreInconsistency,
  detectDirectModeEscalations,
  detectKeypointHallucination,
  detectSubquestionConflicts,
  detectWordCountThresholdAudit,
  reconcileNextGenGrading
} from "./inkReconciler.js";
import { buildNextGenDirectEvaluationJsonSchema, nextgenDirectEvaluationSchema } from "./schemas.js";
import type { SymbolicPrecheckSummary } from "./types.js";
import {
  getSubjectVerifier,
  listSubjectVerifiers,
  registerSubjectVerifier,
  resetSubjectVerifierRegistryForTests,
  runAtomicSubjectVerifier,
  runSubjectiveSubjectAuditor
} from "./verifiers/registry.js";
import {
  composeNextGenVisuals,
  decodeStudentPageContext,
  prepareStage1ContentViewport,
  resolveEffectivePaperStyle
} from "./visualComposer.js";

const NEUTRAL_PRECHECK: SymbolicPrecheckSummary = {
  subquestionId: "Q1",
  effectiveExpression: "",
  effectiveMatchStatus: "no_match",
  effectiveReason: "",
  valueRelation: "unparsed",
  precisionRelation: "not_applicable",
  significantFiguresExpected: null,
  significantFiguresObserved: null,
  significantFiguresSatisfied: null,
  matchingCandidates: [],
  nonMatchingCandidates: [],
  promptDigest: ""
};

afterEach(() => {
  resetSubjectPackRegistryForTests();
  resetSubjectVerifierRegistryForTests();
});

describe("Pika modular SubjectPack registry & paradigm-scoped prompt assembly", () => {
  it("mounts all 9 modular pika_v1 subject packs and 8 non-physics verifier plugins while keeping physics non-overriding", () => {
    const expectedPacks = {
      physics: PHYSICS_SUBJECT_PACK,
      math: MATH_SUBJECT_PACK,
      chemistry: CHEMISTRY_SUBJECT_PACK,
      biology: BIOLOGY_SUBJECT_PACK,
      chinese: CHINESE_SUBJECT_PACK,
      english: ENGLISH_SUBJECT_PACK,
      history: HISTORY_SUBJECT_PACK,
      politics: POLITICS_SUBJECT_PACK,
      geography: GEOGRAPHY_SUBJECT_PACK
    } as const;

    for (const id of SUBJECT_IDS) {
      const pack = getSubjectPack(id);
      expect(pack).toBe(expectedPacks[id]);
      expect(pack.packVersion).toBe("pika_v1");
      expect(pack.coreAxiom.trim().length).toBeGreaterThan(10);
      expect(Object.keys(pack.stageAxiomsByParadigm ?? {}).length).toBeGreaterThan(0);

      if (id === "physics") {
        // Physics remains intentionally unregistered so teacher model verdicts are never locally overridden
        expect(getSubjectVerifier("physics")).toBeUndefined();
      } else {
        const plugin = getSubjectVerifier(id);
        expect(plugin).toBeDefined();
        expect(plugin?.subject).toBe(id);
        expect(Boolean(plugin?.verifyAtomicAnswer || plugin?.auditSubjectiveResponse)).toBe(true);
      }
    }

    expect(listSubjectPacks()).toHaveLength(9);
    expect(listSubjectVerifiers()).toHaveLength(8);
  });
  it("exposes PHYSICS_SUBJECT_PACK as golden reference and supports dynamic runtime registration", () => {
    expect(PHYSICS_SUBJECT_PACK.id).toBe("physics");
    expect(PHYSICS_SUBJECT_PACK.packVersion).toBe("pika_v1");
    expect(listSubjectPacks()).toHaveLength(9);
    expect(getSubjectPack("physics")).toBe(PHYSICS_SUBJECT_PACK);

    const customMath: PikaSubjectPack = {
      ...getSubjectPack("math"),
      coreAxiom: "自定义数学核心公理测试"
    };
    registerSubjectPack(customMath);
    expect(getSubjectPack("math").coreAxiom).toBe("自定义数学核心公理测试");

    resetSubjectPackRegistryForTests();
    expect(getSubjectPack("math").coreAxiom).not.toBe("自定义数学核心公理测试");
  });

  it("keeps legacy physics prompts byte-identical while dynamically isolating non-physics single-subject axioms", () => {
    const legacySmall = getBuiltInSystemPrompt("nextgen_rubric_judge", "small");
    const explicitDefaultPhysics = getBuiltInSystemPrompt("nextgen_rubric_judge", "small", {
      subject: "physics",
      gradingParadigm: "atomic_blank"
    });
    expect(explicitDefaultPhysics).toBe(legacySmall);
    expect(legacySmall.length).toBeLessThan(1200);

    const chineseDictationPrompt = assembleNextGenSystemPrompt("nextgen_blind_perception", "small", {
      subject: "chinese",
      gradingParadigm: "atomic_blank"
    });
    expect(chineseDictationPrompt).toContain("语文");
    expect(chineseDictationPrompt).toContain("零容错");
    // Must never leak axioms from other subjects
    expect(chineseDictationPrompt).not.toContain("离子电荷守恒");
    expect(chineseDictationPrompt).not.toContain("思想政治");
    expect(chineseDictationPrompt).not.toContain("经纬度");

    const essayDirectPrompt = getBuiltInSystemPrompt("nextgen_rubric_judge", "large", {
      subject: "chinese",
      gradingParadigm: "rubric_band_essay",
      blindPerceptionEnabled: false
    });
    expect(essayDirectPrompt).toContain("rubric_band_essay");
    expect(essayDirectPrompt).toContain("bandAssessment");
    expect(essayDirectPrompt).not.toContain("离子电荷守恒");
  });
});

describe("Deterministic gradingEngine band_matrix, GlobalDeductionRule, and schema validation", () => {
  const buildEssayRubric = (): Rubric =>
    rubricSchema.parse({
      title: "23.语文大作文（800字）",
      recognizedQuestionText: "请以“镜与光”为题写一篇不少于800字的议论文。",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "chinese",
      gradingParadigm: "rubric_band_essay",
      paperStyle: "grid_800",
      totalScore: 60,
      warnings: [],
      subquestions: [{
        id: "E1",
        title: "大作文",
        maxScore: 60,
        finalAnswerPolicy: "process_required",
        scoringAggregation: "band_matrix",
        finalAnswers: [],
        bandDefinitions: [
          { bandId: "band_1", label: "一类文", minScore: 51, maxScore: 60, criteriaSummary: "立意深刻、论证严密" },
          { bandId: "band_2", label: "二类文", minScore: 43, maxScore: 50, criteriaSummary: "切题明确、结构完整" },
          { bandId: "band_3", label: "三类文", minScore: 35, maxScore: 42, criteriaSummary: "基本切题、说理一般" },
          { bandId: "band_4", label: "四类文", minScore: 0, maxScore: 34, criteriaSummary: "偏题或字数严重不足" }
        ],
        globalDeductions: [
          { id: "gd_title", kind: "missing_title", description: "缺题目", params: { deduct: 2 }, maxDeduct: 2 },
          { id: "gd_typo", kind: "typo_per_char", description: "错别字", params: { deductPerChar: 1 }, maxDeduct: 3 },
          {
            id: "gd_wc",
            kind: "word_count_shortfall",
            description: "字数不足800字",
            params: { minWords: 800, stepWords: 50, deductPerStep: 1, floorCapWords: 400, floorCapMaxScore: 20 }
          },
          {
            id: "gd_offtopic",
            kind: "off_topic_cap",
            description: "严重偏题封顶",
            params: { severeCapMaxScore: 25, partialCapMaxScore: 38 }
          }
        ],
        scorePoints: [
          { id: "D1", title: "内容立意", description: "切题与思想深度", score: 20, type: "text", pointKind: "rubric_dimension", expected: "立意明确" },
          { id: "D2", title: "表达文采", description: "语言流畅与论证", score: 20, type: "text", pointKind: "rubric_dimension", expected: "表达规范" },
          { id: "D3", title: "发展等级", description: "深刻丰富有文采", score: 20, type: "text", pointKind: "rubric_dimension", expected: "思辨清晰" }
        ],
        deductions: []
      }]
    });

  it("computes deterministic band_matrix global deductions (missing title + capped typos + word count shortfall)", () => {
    const rubric = buildEssayRubric();
    assertRubricIntegrity(rubric);

    const evidence: AnswerEvidence = {
      lines: [{ id: "L1", text: "作文全文约720字", region: [10, 10, 800, 1000], status: "active", confidence: 0.96 }],
      finalAnswers: [],
      ambiguities: []
    };

    const result = calculateGrade({
      id: "essay-band-ok",
      studentId: "S-ESSAY-01",
      fileName: "essay.png",
      rubric,
      evidence,
      finalAnswerJudgements: [{
        subquestionId: "E1",
        status: "incorrect",
        evidenceLineIds: ["L1"],
        studentAnswer: "",
        referenceAnswer: "",
        reason: "按分档矩阵赋分",
        confidence: 0.95
      }],
      decisions: [
        { subquestionId: "E1", pointId: "D1", status: "not_satisfied", awardedScore: 16, evidenceLineIds: ["L1"], evidenceQuote: "首段点题", reason: "二类上", confidence: 0.95, requiresReview: false },
        { subquestionId: "E1", pointId: "D2", status: "not_satisfied", awardedScore: 15, evidenceLineIds: ["L1"], evidenceQuote: "论证清晰", reason: "二类中", confidence: 0.95, requiresReview: false },
        { subquestionId: "E1", pointId: "D3", status: "not_satisfied", awardedScore: 15, evidenceLineIds: ["L1"], evidenceQuote: "举例得当", reason: "二类中", confidence: 0.95, requiresReview: false }
      ],
      bandAssessments: [{
        subquestionId: "E1",
        selectedBandId: "band_2", // [43, 50], raw = 46 -> consistent!
        estimatedWordCount: 720,  // 80 chars short -> ceil(80/50) = 2 pts
        missingTitle: true,       // -2 pts
        typoCount: 5              // capped at maxDeduct = 3 pts
      }],
      modelName: "test-essay-model",
      durationMs: 42
    });

    // 46 - 2 (title) - 3 (typos capped) - 2 (word count) = 39
    expect(result.score).toBe(39);
    expect(result.subquestions[0]!.bandResult?.bandConsistent).toBe(true);
    expect(result.subquestions[0]!.bandResult?.appliedGlobalDeductions).toHaveLength(3);
    expect(result.status).toBe("completed");
  });

  it("blocks band_score_inconsistency and enforces word-count floor cap (<400 chars -> max 20)", () => {
    const rubric = buildEssayRubric();
    const evidence: AnswerEvidence = {
      lines: [{ id: "L1", text: "短篇残文约350字", region: [10, 10, 800, 500], status: "active", confidence: 0.96 }],
      finalAnswers: [],
      ambiguities: []
    };

    const result = calculateGrade({
      id: "essay-band-mismatch-and-floorcap",
      studentId: "S-ESSAY-02",
      fileName: "essay-short.png",
      rubric,
      evidence,
      finalAnswerJudgements: [{
        subquestionId: "E1",
        status: "incorrect",
        evidenceLineIds: ["L1"],
        studentAnswer: "",
        referenceAnswer: "",
        reason: "字数严重不足",
        confidence: 0.95
      }],
      decisions: [
        { subquestionId: "E1", pointId: "D1", status: "not_satisfied", awardedScore: 13, evidenceLineIds: ["L1"], evidenceQuote: "立意一般", reason: "三类", confidence: 0.92, requiresReview: false },
        { subquestionId: "E1", pointId: "D2", status: "not_satisfied", awardedScore: 12, evidenceLineIds: ["L1"], evidenceQuote: "语句通顺", reason: "三类", confidence: 0.92, requiresReview: false },
        { subquestionId: "E1", pointId: "D3", status: "not_satisfied", awardedScore: 12, evidenceLineIds: ["L1"], evidenceQuote: "未完篇", reason: "三类", confidence: 0.92, requiresReview: false }
      ],
      bandAssessments: [{
        subquestionId: "E1",
        selectedBandId: "band_2", // [43, 50], raw = 37 -> INCONSISTENT!
        estimatedWordCount: 350   // < 400 -> floor cap 20!
      }],
      modelName: "test-essay-model",
      durationMs: 30
    });

    expect(result.score).toBeLessThanOrEqual(20);
    expect(result.subquestions[0]!.bandResult?.bandConsistent).toBe(false);
    expect(result.subquestions[0]!.bandResult?.wordCountCapApplied).toBe(20);
    expect(result.status).toBe("needs_review");
    expect(result.scoreResolved).toBe(false);
    expect(result.reviewReasons.some((r) => r.includes("band_score_inconsistency"))).toBe(true);
  });

  it("validates bandDefinitions integrity and keeps multiSubject JSON Schemas OpenAI strict:true compliant", () => {
    const invalidBandRubric = rubricSchema.parse({
      ...buildEssayRubric(),
      subquestions: [{
        ...buildEssayRubric().subquestions[0]!,
        bandDefinitions: [
          { bandId: "b1", label: "倒置档", minScore: 55, maxScore: 45, criteriaSummary: "invalid" }
        ]
      }]
    });
    expect(() => assertRubricIntegrity(invalidBandRubric)).toThrow("最低分");

    const assertStrictSchemaNode = (node: unknown, path: string): void => {
      if (!node || typeof node !== "object") return;
      const rec = node as Record<string, unknown>;
      if (rec.type === "object" && rec.properties && typeof rec.properties === "object") {
        expect(rec.additionalProperties, `${path} must set additionalProperties=false`).toBe(false);
        const propKeys = Object.keys(rec.properties as Record<string, unknown>).sort();
        const reqKeys = Array.isArray(rec.required) ? [...(rec.required as string[])].sort() : [];
        expect(reqKeys, `${path} required must match all properties for strict:true`).toEqual(propKeys);
        for (const [k, child] of Object.entries(rec.properties as Record<string, unknown>)) {
          assertStrictSchemaNode(child, `${path}.${k}`);
        }
      }
      if (rec.items) {
        assertStrictSchemaNode(rec.items, `${path}[]`);
      }
      if (Array.isArray(rec.anyOf)) {
        rec.anyOf.forEach((branch, idx) => assertStrictSchemaNode(branch, `${path}.anyOf[${idx}]`));
      }
    };

    assertStrictSchemaNode(multiSubjectRubricGenerationJsonSchema, "multiSubjectRubricGenerationJsonSchema");
    assertStrictSchemaNode(multiSubjectRubricJsonSchema, "multiSubjectRubricJsonSchema");

    // Verify Zod accepts explicit nulls returned by strict:true models
    const parsedNulls = rubricGenerationSchema.parse({
      title: "18.证明题",
      totalScore: 6,
      subject: "math",
      gradeLevel: null,
      gradingParadigm: "stepwise_derivation",
      paperStyle: null,
      subquestions: [{
        id: "18-1",
        title: "(1)证明",
        maxScore: 6,
        finalAnswerPolicy: "process_required",
        finalAnswers: [],
        scoringAggregation: null,
        pointCapCount: null,
        alternativePaths: null,
        bandDefinitions: null,
        globalDeductions: null,
        literalMatchPolicy: null,
        choiceDomainPattern: null,
        mathAnswerKind: null,
        requiredModuleScope: null,
        paperStyle: null,
        scorePoints: [{
          id: "P1",
          title: "证明步",
          description: "关键推导",
          score: 6,
          type: "formula",
          expected: "AE // OF",
          pointKind: "proof_step",
          pathId: null,
          requiredPremises: null,
          requiredModuleScope: null,
          sourceRequirement: null,
          antiVerbatimCopy: null,
          dualLayerBinding: null
        }],
        deductions: []
      }]
    });
    expect(parsedNulls.paperStyle).toBeUndefined();
    expect(parsedNulls.subquestions[0]?.scorePoints[0]?.pointKind).toBe("proof_step");
  });

  it("ensures pointScoreCaps only caps higher scores down and never inflates 0-score points", () => {
    const rubric = rubricSchema.parse({
      title: "19.政治双层绑定封顶测试",
      recognizedQuestionText: "结合材料分析",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "politics",
      gradingParadigm: "point_matching",
      totalScore: 8,
      warnings: [],
      subquestions: [{
        id: "Q1",
        title: "分析",
        maxScore: 8,
        finalAnswerPolicy: "process_required",
        finalAnswers: [],
        scorePoints: [
          { id: "P1", title: "要点1", description: "原理+材料", score: 4, type: "text", expected: "要点1" },
          { id: "P2", title: "要点2", description: "原理+材料", score: 4, type: "text", expected: "要点2" }
        ],
        deductions: []
      }]
    });

    const evidence: AnswerEvidence = {
      lines: [{ id: "L1", text: "只写了要点1原理未结合材料；要点2完全没写对", region: [0, 0, 500, 300], status: "active", confidence: 0.96 }],
      finalAnswers: [],
      ambiguities: []
    };

    const result = calculateGrade({
      id: "point-cap-no-inflate",
      studentId: "S-CAP-01",
      fileName: "cap.png",
      rubric,
      evidence,
      finalAnswerJudgements: [{
        subquestionId: "Q1",
        status: "incorrect",
        evidenceLineIds: ["L1"],
        studentAnswer: "",
        referenceAnswer: "",
        reason: "采点",
        confidence: 0.95
      }],
      decisions: [
        // P1 satisfied (4 pts) -> capped down to 2 pts
        { subquestionId: "Q1", pointId: "P1", status: "satisfied", evidenceLineIds: ["L1"], evidenceQuote: "要点1原理", reason: "命中原理", confidence: 0.95, requiresReview: false },
        // P2 not_satisfied (0 pts) -> cap of 2 MUST keep it at 0 pts, NEVER inflate to 2!
        { subquestionId: "Q1", pointId: "P2", status: "not_satisfied", awardedScore: 0, evidenceLineIds: ["L1"], evidenceQuote: "要点2错", reason: "答错", confidence: 0.95, requiresReview: false }
      ],
      pointScoreCaps: new Map([
        ["Q1:P1", 2],
        ["Q1:P2", 2]
      ]),
      modelName: "test-pol",
      durationMs: 12
    });

    expect(result.score).toBe(2);
    const p1 = result.subquestions[0]!.decisions.find((d) => d.pointId === "P1")!;
    const p2 = result.subquestions[0]!.decisions.find((d) => d.pointId === "P2")!;
    expect(p1.awardedScore).toBe(2);
    expect(p1.scoringDisposition).toBe("partially_awarded");
    expect(p2.awardedScore).toBe(0);
    expect(p2.scoringDisposition).toBe("not_awarded");
  });
});

describe("NextGen 5-paradigm conflict triggers, visual grid handling, and SubjectVerifierPlugin hooks", () => {
  it("triggers keypoint_hallucination_audit, band_score_inconsistency, and word_count_threshold_audit deterministically", () => {
    expect(computeQuoteOverlapRatio("推动工业革命和生产力跃升", "一、推动了工业革命和生产力的巨大跃升。")).toBeGreaterThan(0.6);
    expect(computeQuoteOverlapRatio("建立君主立宪制与议会主权", "一、推动了工业革命和生产力的巨大跃升。")).toBeLessThan(0.1);

    expect(detectKeypointHallucination({
      studentTranscription: "一、提高了农业产量并促进了人口增长。",
      pointDecisions: [{
        pointId: "KP1",
        status: "satisfied",
        hasPartialScore: false,
        awardedScore: 2,
        evidenceSegmentIds: ["S1"],
        evidenceQuote: "推行重商主义建立海外殖民霸权",
        reason: "命中要点",
        confidence: 0.9,
        requiresReview: false,
        reviewReason: ""
      }]
    })).toBe(true);

    const essaySq: Rubric["subquestions"][number] = {
      id: "E1",
      title: "英语应用文",
      maxScore: 15,
      finalAnswerPolicy: "process_required",
      scoringAggregation: "band_matrix",
      finalAnswers: [],
      bandDefinitions: [
        { bandId: "b5", label: "第五档", minScore: 13, maxScore: 15, criteriaSummary: "极佳" },
        { bandId: "b4", label: "第四档", minScore: 10, maxScore: 12, criteriaSummary: "良好" }
      ],
      globalDeductions: [
        { id: "wc", kind: "word_count_shortfall", description: "词数下限60词", params: { minWords: 60, auditMarginWords: 5 } }
      ],
      scorePoints: [
        { id: "C1", title: "内容", description: "要点", score: 8, type: "text", expected: "完整" },
        { id: "C2", title: "语言", description: "词汇句式", score: 7, type: "text", expected: "流畅" }
      ],
      deductions: []
    };

    expect(detectBandScoreInconsistency({
      subquestion: essaySq,
      pointDecisions: [
        { pointId: "C1", status: "not_satisfied", hasPartialScore: true, awardedScore: 5, evidenceSegmentIds: [], evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "C2", status: "not_satisfied", hasPartialScore: true, awardedScore: 5, evidenceSegmentIds: [], evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" }
      ],
      bandAssessment: {
        selectedBandId: "b5", // 13-15 vs raw 10 -> inconsistent!
        estimatedWordCount: 58,
        missingTitle: false,
        typoCount: 0,
        offTopic: false,
        offTopicSeverity: "none",
        thesisSummary: "",
        structureOutline: "",
        highlightQuotes: []
      }
    })).toBe(true);

    expect(detectWordCountThresholdAudit({
      subquestion: essaySq,
      subject: "english",
      bandAssessment: {
        selectedBandId: "b4",
        estimatedWordCount: 58, // within 60 +- 5
        missingTitle: false,
        typoCount: 0,
        offTopic: false,
        offTopicSeverity: "none",
        thesisSummary: "",
        structureOutline: "",
        highlightQuotes: []
      }
    })).toBe(true);

    expect(detectWordCountThresholdAudit({
      subquestion: essaySq,
      subject: "english",
      bandAssessment: {
        selectedBandId: "b4",
        estimatedWordCount: 88, // well above 60 +- 5
        missingTitle: false,
        typoCount: 0,
        offTopic: false,
        offTopicSeverity: "none",
        thesisSummary: "",
        structureOutline: "",
        highlightQuotes: []
      }
    })).toBe(false);

    // Direct schema builder includes bandAssessment ONLY for rubric_band_essay
    const essaySchema = buildNextGenDirectEvaluationJsonSchema("rubric_band_essay");
    const physicsSchema = buildNextGenDirectEvaluationJsonSchema("atomic_blank");
    const essayItemProps = ((essaySchema.properties as Record<string, unknown>).evaluations as { items: { properties: Record<string, unknown> } }).items.properties;
    const physicsItemProps = ((physicsSchema.properties as Record<string, unknown>).evaluations as { items: { properties: Record<string, unknown> } }).items.properties;
    expect("bandAssessment" in essayItemProps).toBe(true);
    expect("bandAssessment" in physicsItemProps).toBe(false);

    // Zod schema parses bandAssessment cleanly
    const parsed = nextgenDirectEvaluationSchema.parse({
      isSheetEntirelyBlank: false,
      evaluations: [{
        subquestionId: "E1",
        printedSlotBox: { xmin: 0, ymin: 0, xmax: 1000, ymax: 1000 },
        hasHandwrittenInk: true,
        inkBoundingBox: { xmin: 50, ymin: 50, xmax: 950, ymax: 950 },
        presence: "confirmed_answer",
        inkSegments: [],
        observedAnswer: "Dear Tom...",
        ambiguousCandidates: [],
        visualClarity: "crystal_clear",
        finalAnswerStatus: "incorrect",
        constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "五档直评",
        confidence: 0.93,
        pointDecisions: [],
        appliedDeductions: [],
        bandAssessment: {
          selectedBandId: "b5",
          estimatedWordCount: 82,
          missingTitle: false,
          typoCount: 1,
          offTopic: false,
          offTopicSeverity: "none",
          thesisSummary: "邀请信要点齐全",
          structureOutline: "问候-安排-期待回复",
          highlightQuotes: ["I am writing to invite you"]
        }
      }]
    });
    expect(parsed.evaluations[0]?.bandAssessment?.selectedBandId).toBe("b5");
  });

  it("supports dynamic choiceDomainPattern (A-G / T-F) and disables choice slash filter on visual_diagram", async () => {
    const english75Rubric: Rubric = rubricSchema.parse({
      title: "36.英语七选五",
      recognizedQuestionText: "七选五",
      version: 1,
      status: "saved",
      questionType: "small",
      subject: "english",
      gradingParadigm: "atomic_blank",
      totalScore: 2,
      warnings: [],
      subquestions: [{
        id: "36",
        title: "第36题",
        maxScore: 2,
        finalAnswerPolicy: "full_credit",
        choiceDomainPattern: "^[A-G]{1,7}$",
        finalAnswers: [{ expression: "G" }],
        scorePoints: [{ id: "P1", title: "选项", description: "G", score: 2, type: "result", expected: "G" }],
        deductions: []
      }]
    });

    const noFalseTrigger = detectSubquestionConflicts({
      rubric: english75Rubric,
      subquestion: english75Rubric.subquestions[0]!,
      questionType: "small",
      stage1Region: {
        subquestionId: "36",
        printedSlotBox: [100, 100, 300, 300],
        hasHandwrittenInk: true,
        inkBoundingBox: [120, 120, 260, 260],
        presence: "confirmed_answer",
        inkSegments: [{ segmentId: "S1", layer: "active", text: "G", latex: "", box: [120, 120, 260, 260], visualNote: "" }],
        structureSlots: { kind: "choice_set", signOrDirection: "", primaryValueOrMantissa: "G", radicandOrNumerator: "", exponentOrDenominator: "", unit: "", diagramObservation: "" },
        effectiveTranscription: "G",
        ambiguousCandidates: [],
        visualClarity: "crystal_clear",
        confidence: 0.98
      },
      precheck: NEUTRAL_PRECHECK,
      stage2Eval: {
        subquestionId: "36",
        cropObservedAnswer: "G",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["S1"],
        finalAnswerStatus: "correct",
        constraintChecks: { mathematicalEquivalence: "matched", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "",
        confidence: 0.98,
        pointDecisions: [],
        appliedDeductions: []
      }
    });
    expect(noFalseTrigger).toEqual([]);

    // Diagram subquestion with diagonal strokes MUST NOT trigger choice strike-through filter
    const diagramRubric: Rubric = rubricSchema.parse({
      title: "15.化学有机键线式作图",
      recognizedQuestionText: "画出苯乙烯键线式",
      version: 1,
      status: "saved",
      questionType: "small",
      subject: "chemistry",
      gradingParadigm: "visual_diagram",
      totalScore: 4,
      warnings: [],
      subquestions: [{
        id: "D1",
        title: "键线式",
        maxScore: 4,
        finalAnswerPolicy: "process_required",
        finalAnswers: [{ expression: "C" }], // even if expression looks like single letter, visual_diagram MUST disable choice slash filter!
        scorePoints: [{ id: "F1", title: "苯环", description: "含共轭圆圈", score: 2, type: "text", pointKind: "diagram_feature", expected: "苯环" }, { id: "F2", title: "碳碳双键", description: "侧链乙烯基", score: 2, type: "text", pointKind: "diagram_feature", expected: "乙烯基" }],
        deductions: []
      }]
    });

    const diagSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200">
        <rect width="400" height="200" fill="#ffffff" />
        <line x1="120" y1="40" x2="260" y2="160" stroke="#111111" stroke-width="6" />
        <line x1="260" y1="40" x2="120" y2="160" stroke="#111111" stroke-width="6" />
      </svg>`
    );
    const diagPng = await sharp(diagSvg).png().toBuffer();
    const visuals = await composeNextGenVisuals({
      imageBuffer: diagPng,
      rubric: diagramRubric,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [{
          subquestionId: "D1",
          printedSlotBox: [100, 100, 800, 900],
          hasHandwrittenInk: true,
          inkBoundingBox: [200, 150, 700, 850],
          presence: "confirmed_answer",
          inkSegments: [],
          structureSlots: { kind: "diagram", signOrDirection: "", primaryValueOrMantissa: "", radicandOrNumerator: "", exponentOrDenominator: "", unit: "", diagramObservation: "交叉双线" },
          effectiveTranscription: "苯环与双键",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.95
        }]
      }
    });
    expect(visuals.crops.get("D1")?.cropAudit.suspectedStrikeThrough).toBeUndefined();
  });

  it("handles grid_800 and four_line_english paper styles without tight viewport cropping and attenuates red grid lines", async () => {
    const gridEssayRubric: Rubric = rubricSchema.parse({
      title: "作文",
      recognizedQuestionText: "作文",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "chinese",
      gradingParadigm: "rubric_band_essay",
      totalScore: 60,
      warnings: [],
      subquestions: [{
        id: "E1",
        title: "作文",
        maxScore: 60,
        finalAnswerPolicy: "process_required",
        scoringAggregation: "band_matrix",
        finalAnswers: [],
        scorePoints: [{ id: "P1", title: "总评", description: "总评", score: 60, type: "text", expected: "切题" }],
        deductions: []
      }]
    });
    expect(resolveEffectivePaperStyle(gridEssayRubric)).toBe("grid_800");

    // Create an image with red grid cells (<65% span so generic border filter keeps them) + dark black handwriting
    const gridSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
        <rect width="400" height="400" fill="#ffffff" />
        <rect x="80" y="80" width="180" height="180" fill="none" stroke="#e05a5a" stroke-width="3" />
        <line x1="80" y1="140" x2="260" y2="140" stroke="#e05a5a" stroke-width="3" />
        <line x1="140" y1="80" x2="140" y2="260" stroke="#e05a5a" stroke-width="3" />
        <line x1="200" y1="80" x2="200" y2="260" stroke="#e05a5a" stroke-width="3" />
        <rect x="150" y="150" width="60" height="40" fill="#111111" />
      </svg>`
    );
    const gridPng = await sharp(gridSvg).png().toBuffer();

    const blankDecoded = await decodeStudentPageContext(gridPng, { paperStyle: "blank" });
    const gridDecoded = await decodeStudentPageContext(gridPng, { paperStyle: "grid_800" });
    const countMask = (m: Uint8Array | undefined) => (m ? m.reduce((a, b) => a + b, 0) : 0);
    // Red grid pixels are attenuated in grid_800 mode while dark handwriting stays detected
    expect(countMask(gridDecoded?.inkMask?.grid)).toBeLessThan(countMask(blankDecoded?.inkMask?.grid));
    expect(countMask(gridDecoded?.inkMask?.grid)).toBeGreaterThan(500);

    const fallbackImg = { mimeType: "image/png", base64: gridPng.toString("base64") };
    const viewport = await prepareStage1ContentViewport(gridPng, fallbackImg, gridDecoded, { paperStyle: "grid_800" });
    expect(viewport.applied).toBe(false);
    expect(viewport.cropRect).toEqual({ left: 0, top: 0, width: 400, height: 400 });
  });

  it("mounts pluggable SubjectVerifierPlugin hooks and propagates review flags & deterministic score caps", () => {
    registerSubjectVerifier({
      subject: "politics",
      displayName: "思想政治测试校验器",
      auditSubjectiveResponse: (input) => ({
        findings: [{
          kind: "value_redline_review",
          subquestionId: input.subquestion.id,
          severity: "review_required",
          reason: "检出价值导向争议表述，强制人工复核",
          requiresHumanReview: true,
          capMaxScore: 4
        }],
        extraReviewReasons: ["政治合规守卫触发人工复核"],
        extraConflictTriggers: ["judge_uncertain_or_risk"]
      }),
      verifyAtomicAnswer: () => null
    });

    const politicsRubric: Rubric = rubricSchema.parse({
      title: "19.政治辨析题",
      recognizedQuestionText: "结合材料评析该观点",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "politics",
      gradingParadigm: "point_matching",
      totalScore: 8,
      warnings: [],
      subquestions: [{
        id: "Q1",
        title: "辨析",
        maxScore: 8,
        finalAnswerPolicy: "process_required",
        requiredModuleScope: "政治与法治",
        finalAnswers: [],
        scorePoints: [
          { id: "P1", title: "合理面", description: "指出合理处", score: 4, type: "text", pointKind: "keypoint", expected: "合理处", dualLayerBinding: true },
          { id: "P2", title: "片面性", description: "指出不足", score: 4, type: "text", pointKind: "keypoint", expected: "不足处", dualLayerBinding: true }
        ],
        deductions: []
      }]
    });

    const audit = runSubjectiveSubjectAuditor({
      subject: "politics",
      gradingParadigm: "point_matching",
      subquestion: politicsRubric.subquestions[0]!,
      rubric: politicsRubric,
      studentTranscription: "学生作答正文",
      pointDecisions: [
        { pointId: "P1", status: "satisfied", hasPartialScore: false, awardedScore: 4, evidenceQuote: "学生作答", reason: "命中", confidence: 0.95, requiresReview: false, reviewReason: "" },
        { pointId: "P2", status: "satisfied", hasPartialScore: false, awardedScore: 4, evidenceQuote: "学生作答", reason: "命中", confidence: 0.95, requiresReview: false, reviewReason: "" }
      ]
    });
    expect(audit?.findings).toHaveLength(1);
    expect(runAtomicSubjectVerifier({
      subject: "politics",
      gradingParadigm: "atomic_blank",
      studentExpr: "A",
      rules: [{ expression: "A" }],
      subquestion: politicsRubric.subquestions[0]!
    })).toBeNull();

    const escalations = detectDirectModeEscalations({
      rubric: politicsRubric,
      subquestion: politicsRubric.subquestions[0]!,
      questionType: "large",
      directEval: {
        subquestionId: "Q1",
        printedSlotBox: [0, 0, 1000, 1000],
        hasHandwrittenInk: true,
        inkBoundingBox: [10, 10, 900, 900],
        presence: "confirmed_answer",
        inkSegments: [{ segmentId: "S1", layer: "active", text: "学生作答正文", latex: "", box: [10, 10, 900, 900], visualNote: "" }],
        observedAnswer: "学生作答正文",
        ambiguousCandidates: [],
        visualClarity: "crystal_clear",
        finalAnswerStatus: "incorrect",
        constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "采点完成",
        confidence: 0.94,
        pointDecisions: [
          { pointId: "P1", status: "satisfied", hasPartialScore: false, awardedScore: 4, evidenceSegmentIds: ["S1"], evidenceQuote: "学生作答正文", reason: "命中", confidence: 0.95, requiresReview: false, reviewReason: "" },
          { pointId: "P2", status: "satisfied", hasPartialScore: false, awardedScore: 4, evidenceSegmentIds: ["S1"], evidenceQuote: "学生作答正文", reason: "命中", confidence: 0.95, requiresReview: false, reviewReason: "" }
        ],
        appliedDeductions: []
      },
      precheck: NEUTRAL_PRECHECK,
      verifierAudit: audit ?? undefined
    });
    expect(escalations).toContain("judge_uncertain_or_risk");

    const reconciled = reconcileNextGenGrading({
      rubric: politicsRubric,
      imageWidth: 800,
      imageHeight: 600,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [{
          subquestionId: "Q1",
          printedSlotBox: [0, 0, 1000, 1000],
          hasHandwrittenInk: true,
          inkBoundingBox: [10, 10, 900, 900],
          presence: "confirmed_answer",
          inkSegments: [{ segmentId: "S1", layer: "active", text: "学生作答正文", latex: "", box: [10, 10, 900, 900], visualNote: "" }],
          structureSlots: { kind: "plain", signOrDirection: "", primaryValueOrMantissa: "学生作答正文", radicandOrNumerator: "", exponentOrDenominator: "", unit: "", diagramObservation: "" },
          effectiveTranscription: "学生作答正文",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.95
        }]
      },
      prechecks: new Map([["Q1", NEUTRAL_PRECHECK]]),
      crops: new Map(),
      stage2Map: new Map([["Q1", {
        subquestionId: "Q1",
        cropObservedAnswer: "学生作答正文",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["S1"],
        finalAnswerStatus: "incorrect",
        constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "采点完成",
        confidence: 0.94,
        pointDecisions: [
          { pointId: "P1", status: "satisfied", hasPartialScore: false, awardedScore: 4, evidenceSegmentIds: ["S1"], evidenceQuote: "学生作答正文", reason: "命中", confidence: 0.95, requiresReview: false, reviewReason: "" },
          { pointId: "P2", status: "satisfied", hasPartialScore: false, awardedScore: 4, evidenceSegmentIds: ["S1"], evidenceQuote: "学生作答正文", reason: "命中", confidence: 0.95, requiresReview: false, reviewReason: "" }
        ],
        appliedDeductions: []
      }]]),
      conflictsBySubquestion: new Map([["Q1", []]]),
      stage3Map: new Map(),
      verifierAudits: audit ? new Map([["Q1", audit]]) : undefined
    });

    const graded = calculateGrade({
      id: "pol-audit-test",
      studentId: "S-POL-01",
      fileName: "pol.png",
      rubric: politicsRubric,
      evidence: reconciled.evidence,
      finalAnswerJudgements: reconciled.finalAnswerJudgements,
      decisions: reconciled.decisions,
      appliedDeductions: reconciled.appliedDeductions,
      modelName: "test-pol-model",
      durationMs: 25,
      initialReviewReasons: reconciled.extraReviewReasons,
      subquestionScoreCaps: reconciled.subquestionScoreCaps,
      pointScoreCaps: reconciled.pointScoreCaps
    });

    expect(graded.score).toBe(4); // Capped from 8 down to 4 by verifier plugin!
    expect(graded.status).toBe("needs_review");
    expect(graded.reviewReasons.some((r) => r.includes("政治合规守卫"))).toBe(true);
    expect(reconciled.subquestionAudits[0]?.verifierAudit?.subject).toBe("politics");
  });

  it("Round 2 fixes: honors partial awardedScore on satisfied points, supports word_count_shortfall deductAmount, clears resolved Stage 3 review reasons, and deduplicates active transcriptions", () => {
    // 1. Bug A: satisfied points with 0 < awardedScore < point.score are forwarded by reconcileNextGenGrading
    //    and respected by calculateGrade (both point_matching and band_matrix), while awardedScore=0 stays full score.
    const politicsRubric: Rubric = rubricSchema.parse({
      title: "22.政治材料题（双层绑定半扣）",
      recognizedQuestionText: "结合材料运用经济与社会知识分析",
      version: 3,
      status: "saved",
      questionType: "large",
      subject: "politics",
      gradingParadigm: "point_matching",
      totalScore: 9,
      warnings: [],
      subquestions: [{
        id: "q22",
        title: "经济分析",
        maxScore: 9,
        finalAnswerPolicy: "process_required",
        scoringAggregation: "any_k_cap",
        pointCapCount: 3,
        finalAnswers: [],
        scorePoints: [
          { id: "pol1", title: "创新发展", description: "原理+材料", score: 3, type: "text", pointKind: "keypoint", expected: "创新" },
          { id: "pol2", title: "市场作用", description: "原理+材料", score: 3, type: "text", pointKind: "keypoint", expected: "市场" },
          { id: "pol3", title: "宏观调控", description: "原理+材料", score: 3, type: "text", pointKind: "keypoint", expected: "政府" }
        ],
        deductions: []
      }]
    });

    const polReconciled = reconcileNextGenGrading({
      rubric: politicsRubric,
      imageWidth: 800,
      imageHeight: 600,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [{
          subquestionId: "q22",
          printedSlotBox: [0, 0, 1000, 1000],
          hasHandwrittenInk: true,
          inkBoundingBox: [10, 10, 900, 900],
          presence: "confirmed_answer",
          inkSegments: [{ segmentId: "S1", layer: "active", text: "坚持创新发展理念，发挥市场决定性作用与科学宏观调控。", latex: "", box: [10, 10, 900, 900], visualNote: "" }],
          structureSlots: { kind: "plain", signOrDirection: "", primaryValueOrMantissa: "", radicandOrNumerator: "", exponentOrDenominator: "", unit: "", diagramObservation: "" },
          effectiveTranscription: "坚持创新发展理念，发挥市场决定性作用与科学宏观调控。",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.98
        }]
      },
      prechecks: new Map([["q22", NEUTRAL_PRECHECK]]),
      crops: new Map(),
      stage2Map: new Map([["q22", {
        subquestionId: "q22",
        cropObservedAnswer: "坚持创新发展理念，发挥市场决定性作用与科学宏观调控。",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["S1"],
        finalAnswerStatus: "incorrect",
        constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "仅背原理无材料，三点各给半扣 1.5 分",
        confidence: 0.98,
        pointDecisions: [
          { pointId: "pol1", status: "satisfied", hasPartialScore: true, awardedScore: 1.5, evidenceSegmentIds: ["S1"], evidenceQuote: "坚持创新发展理念", reason: "仅原理给半扣", confidence: 0.98, requiresReview: false, reviewReason: "" },
          { pointId: "pol2", status: "satisfied", hasPartialScore: true, awardedScore: 1.5, evidenceSegmentIds: ["S1"], evidenceQuote: "发挥市场决定性作用", reason: "仅原理给半扣", confidence: 0.98, requiresReview: false, reviewReason: "" },
          { pointId: "pol3", status: "satisfied", hasPartialScore: false, awardedScore: 1.5, evidenceSegmentIds: ["S1"], evidenceQuote: "科学宏观调控", reason: "仅原理给半扣", confidence: 0.98, requiresReview: false, reviewReason: "" }
        ],
        appliedDeductions: []
      }]]),
      conflictsBySubquestion: new Map([["q22", []]]),
      stage3Map: new Map()
    });

    const polGrade = calculateGrade({
      id: "r2-pol-partial",
      studentId: "S-R2-1",
      fileName: "pol.png",
      rubric: politicsRubric,
      evidence: polReconciled.evidence,
      finalAnswerJudgements: polReconciled.finalAnswerJudgements,
      decisions: polReconciled.decisions,
      appliedDeductions: polReconciled.appliedDeductions,
      modelName: "test-model",
      durationMs: 10
    });
    expect(polGrade.score).toBe(4.5);
    expect(polGrade.subquestions[0]?.decisions.map((d) => d.awardedScore)).toEqual([1.5, 1.5, 1.5]);
    expect(polGrade.subquestions[0]?.decisions.every((d) => d.scoringDisposition === "partially_awarded")).toBe(true);

    // Ensure satisfied with dummy awardedScore=0 STILL gives full point.score (never accidentally zeros out).
    const dummyZeroGrade = calculateGrade({
      id: "r2-dummy-zero",
      studentId: "S-R2-1B",
      fileName: "pol.png",
      rubric: politicsRubric,
      evidence: polReconciled.evidence,
      finalAnswerJudgements: polReconciled.finalAnswerJudgements,
      decisions: [
        { subquestionId: "q22", pointId: "pol1", status: "satisfied", awardedScore: 0, evidenceLineIds: ["q22::S1"], evidenceQuote: "q", reason: "ok", confidence: 0.98, requiresReview: false },
        { subquestionId: "q22", pointId: "pol2", status: "satisfied", evidenceLineIds: ["q22::S1"], evidenceQuote: "q", reason: "ok", confidence: 0.98, requiresReview: false },
        { subquestionId: "q22", pointId: "pol3", status: "satisfied", awardedScore: 3, evidenceLineIds: ["q22::S1"], evidenceQuote: "q", reason: "ok", confidence: 0.98, requiresReview: false }
      ],
      appliedDeductions: [],
      modelName: "test-model",
      durationMs: 10
    });
    expect(dummyZeroGrade.score).toBe(9);

    // 2. Bug B: word_count_shortfall with params.deductAmount (no stepWords) deducts fixed amount (e.g. 2 pts),
    //    and missing_title respects params.deductAmount even without maxDeduct.
    const engEssayRubric: Rubric = rubricSchema.parse({
      title: "英语应用文邀请信",
      recognizedQuestionText: "写一封80词左右邀请信",
      version: 3,
      status: "saved",
      questionType: "large",
      subject: "english",
      gradingParadigm: "rubric_band_essay",
      totalScore: 15,
      warnings: [],
      subquestions: [{
        id: "q_essay",
        title: "应用文",
        maxScore: 15,
        finalAnswerPolicy: "process_required",
        scoringAggregation: "band_matrix",
        finalAnswers: [],
        bandDefinitions: [
          { bandId: "band_5", label: "第五档", minScore: 13, maxScore: 15, criteriaSummary: "优秀" },
          { bandId: "band_4", label: "第四档", minScore: 10, maxScore: 12, criteriaSummary: "良好" },
          { bandId: "band_2", label: "第二档", minScore: 4, maxScore: 6, criteriaSummary: "较差" }
        ],
        globalDeductions: [
          { id: "gd_wc", kind: "word_count_shortfall", description: "少于60词扣2分", params: { minWords: 60, deductAmount: 2 }, maxDeduct: 2 },
          { id: "gd_title", kind: "missing_title", description: "缺标题扣3分", params: { deductAmount: 3 } }
        ],
        scorePoints: [
          { id: "d1", title: "内容", description: "要点", score: 6, type: "text", pointKind: "rubric_dimension", expected: "要点" },
          { id: "d2", title: "语言", description: "语法", score: 6, type: "text", pointKind: "rubric_dimension", expected: "语法" },
          { id: "d3", title: "格式", description: "衔接", score: 3, type: "text", pointKind: "rubric_dimension", expected: "格式" }
        ],
        deductions: []
      }]
    });

    const essayEvidence: AnswerEvidence = {
      lines: [{ id: "L1", text: "Dear Smith, Our school have a festival.", region: [0, 0, 100, 100], status: "active", confidence: 0.98, alternatives: [] }],
      finalAnswers: [{ subquestionId: "q_essay", lineId: "L1", expression: "short essay", confidence: 0.98 }],
      ambiguities: []
    };
    const engGrade = calculateGrade({
      id: "r2-eng-deduct",
      studentId: "S-R2-2",
      fileName: "eng.png",
      rubric: engEssayRubric,
      evidence: essayEvidence,
      finalAnswerJudgements: [{
        subquestionId: "q_essay",
        status: "incorrect",
        answerPresence: "confirmed_answer",
        evidenceLineIds: ["L1"],
        studentAnswer: "short essay",
        referenceAnswer: "",
        reason: "第二档5分减词数2分",
        confidence: 0.96
      }],
      decisions: [
        { subquestionId: "q_essay", pointId: "d1", status: "not_satisfied", awardedScore: 2, evidenceLineIds: ["L1"], evidenceQuote: "Our school", reason: "缺要点", confidence: 0.96, requiresReview: false },
        { subquestionId: "q_essay", pointId: "d2", status: "not_satisfied", awardedScore: 2, evidenceLineIds: ["L1"], evidenceQuote: "have", reason: "语法错", confidence: 0.96, requiresReview: false },
        { subquestionId: "q_essay", pointId: "d3", status: "not_satisfied", awardedScore: 1, evidenceLineIds: ["L1"], evidenceQuote: "Dear Smith", reason: "格式欠佳", confidence: 0.96, requiresReview: false }
      ],
      modelName: "test-model",
      durationMs: 10,
      bandAssessments: [{
        subquestionId: "q_essay",
        selectedBandId: "band_2",
        estimatedWordCount: 33,
        missingTitle: false
      }]
    });
    expect(engGrade.score).toBe(3); // 5 - 2 = 3 (fixed deductAmount=2, not step=1!)
    expect(engGrade.subquestions[0]?.bandResult?.appliedGlobalDeductions[0]?.deductedScore).toBe(2);

    // Also verify band inconsistency uses satisfied partial scores (4 + 4 + 3 = 11 fits band_4 [10, 12],
    // whereas summing full max scores 6 + 6 + 3 = 15 would have falsely flagged inconsistency!).
    expect(detectBandScoreInconsistency({
      subquestion: engEssayRubric.subquestions[0]!,
      pointDecisions: [
        { pointId: "d1", status: "satisfied", hasPartialScore: true, awardedScore: 4, evidenceSegmentIds: [], evidenceQuote: "", reason: "", confidence: 0.96, requiresReview: false, reviewReason: "" },
        { pointId: "d2", status: "satisfied", hasPartialScore: true, awardedScore: 4, evidenceSegmentIds: [], evidenceQuote: "", reason: "", confidence: 0.96, requiresReview: false, reviewReason: "" },
        { pointId: "d3", status: "satisfied", hasPartialScore: false, awardedScore: 3, evidenceSegmentIds: [], evidenceQuote: "", reason: "", confidence: 0.96, requiresReview: false, reviewReason: "" }
      ],
      bandAssessment: {
        selectedBandId: "band_4",
        estimatedWordCount: 80,
        missingTitle: false,
        typoCount: 0,
        offTopic: false,
        offTopicSeverity: "none",
        thesisSummary: "",
        structureOutline: "",
        highlightQuotes: []
      }
    })).toBe(false);

    // 3. Optimization C: explicit globalDeductions: [] must NOT fall back to pack default word count rules;
    //    and Stage 3 resolving word_count_threshold_audit with confidence >= 0.95 & requiresHumanReview=false clears stale review flag.
    const histNoWcSq: Rubric["subquestions"][number] = {
      ...engEssayRubric.subquestions[0]!,
      id: "q21",
      title: "历史小论文",
      globalDeductions: []
    };
    expect(detectWordCountThresholdAudit({
      subquestion: histNoWcSq,
      subject: "history",
      bandAssessment: {
        selectedBandId: "band_5",
        estimatedWordCount: 199,
        missingTitle: false,
        typoCount: 0,
        offTopic: false,
        offTopicSeverity: "none",
        thesisSummary: "",
        structureOutline: "",
        highlightQuotes: []
      }
    })).toBe(false);

    const resolvedS3 = reconcileNextGenGrading({
      rubric: engEssayRubric,
      imageWidth: 800,
      imageHeight: 600,
      blindPerception: {
        isSheetEntirelyBlank: false,
        regions: [{
          subquestionId: "q_essay",
          printedSlotBox: [0, 0, 1000, 1000],
          hasHandwrittenInk: true,
          inkBoundingBox: [10, 10, 900, 900],
          presence: "confirmed_answer",
          inkSegments: [{ segmentId: "S1", layer: "active", text: "Dear Smith...", latex: "", box: [10, 10, 900, 900], visualNote: "" }],
          structureSlots: { kind: "plain", signOrDirection: "", primaryValueOrMantissa: "", radicandOrNumerator: "", exponentOrDenominator: "", unit: "", diagramObservation: "" },
          effectiveTranscription: "Dear Smith...",
          ambiguousCandidates: [],
          visualClarity: "crystal_clear",
          confidence: 0.98
        }]
      },
      prechecks: new Map([["q_essay", NEUTRAL_PRECHECK]]),
      crops: new Map(),
      stage2Map: new Map([["q_essay", {
        subquestionId: "q_essay",
        cropObservedAnswer: "Dear Smith...",
        agreesWithStage1Blind: true,
        stage1OverrideEvidence: "",
        referencedActiveSegmentIds: ["S1"],
        finalAnswerStatus: "incorrect",
        constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
        riskFlags: ["none"],
        reason: "词数明显不足",
        confidence: 0.95,
        pointDecisions: [
          { pointId: "d1", status: "not_satisfied", hasPartialScore: true, awardedScore: 2, evidenceSegmentIds: ["S1"], evidenceQuote: "Dear Smith", reason: "缺要点", confidence: 0.95, requiresReview: false, reviewReason: "" },
          { pointId: "d2", status: "not_satisfied", hasPartialScore: true, awardedScore: 2, evidenceSegmentIds: ["S1"], evidenceQuote: "Dear Smith", reason: "语法错", confidence: 0.95, requiresReview: false, reviewReason: "" },
          { pointId: "d3", status: "not_satisfied", hasPartialScore: true, awardedScore: 1, evidenceSegmentIds: ["S1"], evidenceQuote: "Dear Smith", reason: "格式欠佳", confidence: 0.95, requiresReview: false, reviewReason: "" }
        ],
        appliedDeductions: [],
        bandAssessment: {
          selectedBandId: "band_2",
          estimatedWordCount: 33,
          missingTitle: false,
          typoCount: 0,
          offTopic: false,
          offTopicSeverity: "none",
          thesisSummary: "",
          structureOutline: "",
          highlightQuotes: []
        }
      }]]),
      conflictsBySubquestion: new Map([["q_essay", ["word_count_threshold_audit"]]]),
      stage3Map: new Map([["q_essay", {
        subquestionId: "q_essay",
        characterForensics: [],
        resolvedExpression: "Dear Smith...",
        confirmedActiveSegmentIds: ["S1"],
        finalAnswerStatus: "incorrect",
        constraintChecks: { mathematicalEquivalence: "not_applicable", significantFigures: "not_required", unitAndDirection: "not_required" },
        visualForensicSummary: "高清核对确为33词，远低于60词无临界争议",
        confidence: 0.98,
        requiresHumanReview: false,
        reviewReason: "",
        pointDecisions: [
          { pointId: "d1", status: "not_satisfied", hasPartialScore: true, awardedScore: 2, evidenceSegmentIds: ["S1"], evidenceQuote: "Dear Smith", reason: "缺要点", confidence: 0.98, requiresReview: false, reviewReason: "" },
          { pointId: "d2", status: "not_satisfied", hasPartialScore: true, awardedScore: 2, evidenceSegmentIds: ["S1"], evidenceQuote: "Dear Smith", reason: "语法错", confidence: 0.98, requiresReview: false, reviewReason: "" },
          { pointId: "d3", status: "not_satisfied", hasPartialScore: true, awardedScore: 1, evidenceSegmentIds: ["S1"], evidenceQuote: "Dear Smith", reason: "格式欠佳", confidence: 0.98, requiresReview: false, reviewReason: "" }
        ],
        appliedDeductions: [],
        bandAssessment: {
          selectedBandId: "band_2",
          estimatedWordCount: 33,
          missingTitle: false,
          typoCount: 0,
          offTopic: false,
          offTopicSeverity: "none",
          thesisSummary: "",
          structureOutline: "",
          highlightQuotes: []
        }
      }]])
    });
    expect(resolvedS3.extraReviewReasons).toEqual([]);

    // 4. Deduplicated active transcription never doubles full-essay text while preserving distinct derivation steps.
    const fullEssay = "Dear Smith, Our school have a festival. Please come.";
    expect(buildDeduplicatedActiveTranscription(fullEssay, ["Dear Smith, Our school have a festival.", "Please come."])).toBe(fullEssay);
    expect(buildDeduplicatedActiveTranscription("x = 2", ["设未知数 x", "2x = 4", "解得 x = 2"])).toBe("设未知数 x\n2x = 4\n解得 x = 2");
  });
});
