import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionRubric } from "../../../shared/types.js";
import {
  CHINESE_ESSAY_FOUR_BAND_MATRIX,
  CHINESE_SUBJECT_PACK
} from "../../../shared/subjectPacks/packs/chinese.js";
import {
  auditClassicalTranslationLinkage,
  chineseVerifierPlugin,
  countChineseEssayCharacters,
  evaluateChineseEssayGlobalDeductions,
  evaluateChineseQuoteGrounding,
  verifyChineseLiteral
} from "./chineseVerifier.js";
import type { SubjectivePointAuditInput } from "./types.js";

function makeSubquestion(overrides: Partial<SubquestionRubric> = {}): SubquestionRubric {
  return {
    id: "q1",
    title: "名句默写",
    maxScore: 2,
    finalAnswerPolicy: "full_credit",
    finalAnswers: [],
    scorePoints: [],
    deductions: [],
    ...overrides
  };
}

function makeRubric(subquestion: SubquestionRubric, overrides: Partial<Rubric> = {}): Rubric {
  return {
    title: "语文测试题",
    recognizedQuestionText: "按要求作答",
    version: 1,
    status: "saved",
    questionType: "large",
    subject: "chinese",
    gradeLevel: "high",
    gradingParadigm: "point_matching",
    totalScore: subquestion.maxScore,
    subquestions: [subquestion],
    warnings: [],
    ...overrides
  };
}

describe("CHINESE_SUBJECT_PACK", () => {
  it("conforms to pika_v1 contract with grid_800 essay paper style and non-formula renderer", () => {
    expect(CHINESE_SUBJECT_PACK.packVersion).toBe("pika_v1");
    expect(CHINESE_SUBJECT_PACK.id).toBe("chinese");
    expect(CHINESE_SUBJECT_PACK.defaultPaperStyleByParadigm?.rubric_band_essay).toBe("grid_800");
    expect(CHINESE_SUBJECT_PACK.disableChoiceSlashFilterForNonChoice).toBe(true);
    expect(CHINESE_SUBJECT_PACK.rendererPolicy.autoDetectInlineFormula).toBe(false);
    expect(CHINESE_SUBJECT_PACK.rendererPolicy.enableMhchem).toBe(false);
    expect(CHINESE_SUBJECT_PACK.stageAxiomsByParadigm?.atomic_blank?.stage1Blind).toBeTruthy();
    expect(CHINESE_SUBJECT_PACK.stageAxiomsByParadigm?.point_matching?.stage2Judge).toBeTruthy();
    expect(CHINESE_SUBJECT_PACK.stageAxiomsByParadigm?.rubric_band_essay?.rubricBuild).toBeTruthy();
    expect((CHINESE_SUBJECT_PACK.confusableCharacters?.length ?? 0)).toBeGreaterThanOrEqual(30);
  });
});

describe("verifyChineseLiteral (strict_literal zero tolerance)", () => {
  it("accepts exact character matches and strips punctuation by default", () => {
    const res = verifyChineseLiteral("山水清音", [{ expression: "山水清音，" }]);
    expect(res.status).toBe("equivalent");
    expect(res.diffs).toHaveLength(0);
  });

  it("enforces exact punctuation when stripPunctuation is false", () => {
    const res = verifyChineseLiteral("山水清音", [{ expression: "山水清音，" }], {
      stripPunctuation: false
    });
    expect(res.status).toBe("contradictory");
    expect(res.diffs).toHaveLength(1);
    expect(res.diffs[0]?.kind).toBe("missing_char");
    expect(res.diffs[0]?.referenceChars).toBe("，");
  });

  it("rejects single confusable wrong character with zero tolerance and forensic note", () => {
    const res = verifyChineseLiteral("契而不舍", [{ expression: "锲而不舍" }]);
    expect(res.status).toBe("contradictory");
    expect(res.diffs).toHaveLength(1);
    expect(res.diffs[0]?.kind).toBe("wrong_char");
    expect(res.diffs[0]?.studentChars).toBe("契");
    expect(res.diffs[0]?.referenceChars).toBe("锲");
    expect(res.confusableHits).toHaveLength(1);
    expect(res.confusableHits[0]?.note).toContain("金字旁");
    expect(res.vetoReason).toContain("形近错别字");
  });

  it("detects missing, extra, and transposed characters strictly", () => {
    const missing = verifyChineseLiteral("清风徐", [{ expression: "清风徐来" }]);
    expect(missing.status).toBe("contradictory");
    expect(missing.diffs.some((d) => d.kind === "missing_char" && d.referenceChars === "来")).toBe(true);

    const extra = verifyChineseLiteral("清风徐来也", [{ expression: "清风徐来" }]);
    expect(extra.status).toBe("contradictory");
    expect(extra.diffs.some((d) => d.kind === "extra_char" && d.studentChars === "也")).toBe(true);

    const transposed = verifyChineseLiteral("风清徐来", [{ expression: "清风徐来" }]);
    expect(transposed.status).toBe("contradictory");
    expect(transposed.diffs.some((d) => d.kind === "transposed_chars")).toBe(true);
  });

  it("respects controlled orthographic variant whitelist and keeps edition variants opt-in", () => {
    const allowed = verifyChineseLiteral("奇峯突起", [{ expression: "奇峰突起" }]);
    expect(allowed.status).toBe("equivalent");
    expect(allowed.usedControlledVariants).toEqual([{ index: 1, studentChar: "峯", referenceChar: "峰" }]);

    const disabled = verifyChineseLiteral("奇峯突起", [{ expression: "奇峰突起" }], {
      allowControlledVariants: false
    });
    expect(disabled.status).toBe("contradictory");

    // Edition-sensitive 唯/惟 is rejected by default unless explicitly opted in
    const editionDefault = verifyChineseLiteral("惟余莽莽", [{ expression: "唯余莽莽" }]);
    expect(editionDefault.status).toBe("contradictory");

    const editionOptIn = verifyChineseLiteral("惟余莽莽", [{ expression: "唯余莽莽" }], {
      controlledVariantGroups: [["唯", "惟"]]
    });
    expect(editionOptIn.status).toBe("equivalent");
    expect(editionOptIn.usedControlledVariants).toEqual([{ index: 0, studentChar: "惟", referenceChar: "唯" }]);
  });

  it("returns no_match for blank input", () => {
    const res = verifyChineseLiteral("   ", [{ expression: "清风徐来" }]);
    expect(res.status).toBe("no_match");
  });
});

describe("chineseVerifierPlugin.verifyAtomicAnswer", () => {
  it("flags score_sensitive_ambiguity when ambiguousCandidates split matching and non-matching", () => {
    const sq = makeSubquestion({
      finalAnswers: [{ expression: "沧海一粟" }]
    });
    const out = chineseVerifierPlugin.verifyAtomicAnswer?.({
      subject: "chinese",
      gradingParadigm: "atomic_blank",
      studentExpr: "沧海一栗",
      ambiguousCandidates: ["沧海一粟", "沧海一栗"],
      rules: sq.finalAnswers,
      subquestion: sq
    });
    expect(out).not.toBeNull();
    expect(out!.summary.effectiveMatchStatus).toBe("contradictory");
    expect(out!.summary.matchingCandidates).toEqual(["沧海一粟"]);
    expect(out!.summary.nonMatchingCandidates).toEqual(["沧海一栗"]);
    expect(out!.extraConflictTriggers).toContain("score_sensitive_ambiguity");
    expect(out!.vetoReason).toContain("粟");
    expect(out!.advisoryNotes?.[0]).toContain("米");
  });

  it("verifies Chinese objective choice blanks and flags out-of-domain characters", () => {
    const sq = makeSubquestion({
      title: "客观选择题",
      choiceDomainPattern: "^[A-E]{1,2}$",
      finalAnswers: [{ expression: "BD" }]
    });
    const ok = chineseVerifierPlugin.verifyAtomicAnswer?.({
      subject: "chinese",
      gradingParadigm: "atomic_blank",
      studentExpr: "D、B",
      rules: sq.finalAnswers,
      subquestion: sq
    });
    expect(ok?.summary.effectiveMatchStatus).toBe("equivalent");

    const bad = chineseVerifierPlugin.verifyAtomicAnswer?.({
      subject: "chinese",
      gradingParadigm: "atomic_blank",
      studentExpr: "H/",
      rules: sq.finalAnswers,
      subquestion: sq
    });
    expect(bad?.summary.effectiveMatchStatus).toBe("contradictory");
    expect(bad?.extraConflictTriggers).toContain("stroke_alteration_audit");
  });

  it("honors rubric-level controlledVariantWhitelist on SubquestionRubric", () => {
    const sq = makeSubquestion({
      finalAnswers: [{ expression: "唯见清风" }],
      controlledVariantWhitelist: [["唯", "惟"]]
    });
    const out = chineseVerifierPlugin.verifyAtomicAnswer?.({
      subject: "chinese",
      gradingParadigm: "atomic_blank",
      studentExpr: "惟见清风",
      rules: sq.finalAnswers,
      subquestion: sq
    });
    expect(out?.summary.effectiveMatchStatus).toBe("equivalent");
    expect(out?.advisoryNotes?.[0]).toContain("惟↔唯");
  });
});

describe("Classical Chinese translation linkage & Modern reading grounding", () => {
  it("caps fluency point to 0 when 0 lexical keypoints are hit in classical translation", () => {
    const sq = makeSubquestion({
      id: "trans-1",
      title: "文言文句子翻译（1）",
      maxScore: 4,
      finalAnswerPolicy: "process_required",
      scorePoints: [
        { id: "p1", title: "实词「假」", description: "译为借助、利用", score: 1, type: "text", expected: "借助", pointKind: "keypoint" },
        { id: "p2", title: "实词「致」", description: "译为到达", score: 1, type: "text", expected: "到达", pointKind: "keypoint" },
        { id: "p3", title: "定语后置句式", description: "倒装还原", score: 1, type: "text", expected: "还原语序", pointKind: "keypoint" },
        { id: "p4", title: "句意通顺度", description: "整体大意流畅通顺", score: 1, type: "text", expected: "通顺", pointKind: "text" }
      ]
    });
    const rubric = makeRubric(sq, { title: "文言文翻译题" });
    const input: SubjectivePointAuditInput = {
      subject: "chinese",
      gradingParadigm: "point_matching",
      subquestion: sq,
      rubric,
      studentTranscription: "他自己走过这条路回家了。",
      pointDecisions: [
        { pointId: "p1", status: "not_satisfied", awardedScore: 0, hasPartialScore: false, evidenceQuote: "", reason: "未译出", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "p2", status: "not_satisfied", awardedScore: 0, hasPartialScore: false, evidenceQuote: "", reason: "未译出", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "p3", status: "not_satisfied", awardedScore: 0, hasPartialScore: false, evidenceQuote: "", reason: "未体现", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "p4", status: "satisfied", awardedScore: 1, hasPartialScore: false, evidenceQuote: "他自己走过这条路回家了", reason: "语句通顺", confidence: 0.9, requiresReview: false, reviewReason: "" }
      ]
    };

    const linkage = auditClassicalTranslationLinkage(input);
    expect(linkage).toHaveLength(1);
    expect(linkage[0]?.severity).toBe("cap_score");
    expect(linkage[0]?.pointScoreCap).toEqual({ pointId: "p4", maxScore: 0 });

    // If at least 1 lexical point hits, fluency is preserved
    const withHit: SubjectivePointAuditInput = {
      ...input,
      pointDecisions: input.pointDecisions.map((d) =>
        d.pointId === "p1" ? { ...d, status: "satisfied" as const, awardedScore: 1, evidenceQuote: "借助" } : d
      )
    };
    expect(auditClassicalTranslationLinkage(withHit)).toHaveLength(0);
  });

  it("audits verbatim quote grounding and any_k_cap ceiling in modern reading", () => {
    expect(evaluateChineseQuoteGrounding("运用比喻手法突出孤独感", "作者运用比喻手法，生动突出人物的孤独感。").grounded).toBe(true);
    expect(evaluateChineseQuoteGrounding("表达了对自然山水的热烈赞美", "文章批判了城市化带来的冷漠与隔阂。").grounded).toBe(false);

    const sq = makeSubquestion({
      id: "read-1",
      title: "现代文阅读简答",
      maxScore: 6,
      finalAnswerPolicy: "process_required",
      scoringAggregation: "any_k_cap",
      pointCapCount: 3,
      scorePoints: [
        { id: "k1", title: "要点1", description: "结构照应", score: 2, type: "text", expected: "首尾呼应", pointKind: "keypoint" },
        { id: "k2", title: "要点2", description: "人物心理", score: 2, type: "text", expected: "孤独感", pointKind: "keypoint" },
        { id: "k3", title: "要点3", description: "意象作用", score: 2, type: "text", expected: "烘托氛围", pointKind: "keypoint" },
        { id: "k4", title: "要点4", description: "主题升华", score: 2, type: "text", expected: "反思现代性", pointKind: "keypoint" }
      ]
    });
    const out = chineseVerifierPlugin.auditSubjectiveResponse?.({
      subject: "chinese",
      gradingParadigm: "point_matching",
      subquestion: sq,
      rubric: makeRubric(sq),
      studentTranscription: "1.与开头相呼应，结构完整；2.烘托出冷清孤寂的氛围；3.深化了对现代社会疏离感的反思。",
      pointDecisions: [
        { pointId: "k1", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "与开头相呼应，结构完整", reason: "命中", confidence: 0.95, requiresReview: false, reviewReason: "" },
        { pointId: "k2", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "完全凭空捏造的一段无关文字", reason: "疑似幻觉", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "k3", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "烘托出冷清孤寂的氛围", reason: "命中", confidence: 0.95, requiresReview: false, reviewReason: "" },
        { pointId: "k4", status: "satisfied", awardedScore: 2, hasPartialScore: false, evidenceQuote: "深化了对现代社会疏离感的反思", reason: "命中", confidence: 0.95, requiresReview: false, reviewReason: "" }
      ]
    });

    expect(out).not.toBeNull();
    expect(out!.extraConflictTriggers).toContain("keypoint_hallucination_audit");
    expect(out!.findings.some((f) => f.kind === "keypoint_hallucination" && f.pointId === "k2")).toBe(true);
    expect(out!.findings.some((f) => f.severity === "cap_score" && f.capMaxScore === 6)).toBe(true);
  });
});

describe("Chinese 800-char grid essay four-band matrix & global deductions", () => {
  it("counts Chinese essay characters while ignoring struck-out spans and whitespace", () => {
    const count = countChineseEssayCharacters("标题\n\n这是正文，~~划掉的错字~~共含2026年。");
    // 标题(2) + 这是正文，(5) + 共含(2) + 2026(ceil(4/2)=2) + 年。(2) = 13
    expect(count).toBe(13);
  });

  it("computes deterministic missing-title, word-shortfall, typo cap, and <400 floor cap", () => {
    const normal = evaluateChineseEssayGlobalDeductions({
      rawScore: 48,
      maxScore: 60,
      wordCount: 720, // short 80 chars -> ceil(80/50)=2 pts
      missingTitle: true, // -2 pts
      typoCount: 5 // capped at -3 pts
    });
    expect(normal.missingTitleDeduction).toBe(2);
    expect(normal.wordCountShortfallDeduction).toBe(2);
    expect(normal.typoDeduction).toBe(3);
    expect(normal.totalDeduction).toBe(7);
    expect(normal.finalScore).toBe(41);

    const floorCapped = evaluateChineseEssayGlobalDeductions({
      rawScore: 42,
      maxScore: 60,
      wordCount: 350 // < 400 -> hard cap 20
    });
    expect(floorCapped.hardScoreCap).toBe(20);
    expect(floorCapped.finalScore).toBe(20);

    const offTopic = evaluateChineseEssayGlobalDeductions({
      rawScore: 46,
      maxScore: 60,
      wordCount: 850,
      offTopicSeverity: "severe"
    });
    expect(offTopic.hardScoreCap).toBe(34);
    expect(offTopic.finalScore).toBe(34);
  });

  it("detects band_score_inconsistency and word_count_threshold_audit on 800-char boundary", () => {
    const sq = makeSubquestion({
      id: "essay-1",
      title: "大作文（60分）",
      maxScore: 60,
      finalAnswerPolicy: "process_required",
      scoringAggregation: "band_matrix",
      bandDefinitions: [...CHINESE_ESSAY_FOUR_BAND_MATRIX],
      scorePoints: [
        { id: "d1", title: "内容", description: "立意与材料", score: 20, type: "text", expected: "", pointKind: "rubric_dimension" },
        { id: "d2", title: "表达", description: "结构与语言", score: 20, type: "text", expected: "", pointKind: "rubric_dimension" },
        { id: "d3", title: "发展等级", description: "深刻与文采", score: 20, type: "text", expected: "", pointKind: "rubric_dimension" }
      ]
    });
    const out = chineseVerifierPlugin.auditSubjectiveResponse?.({
      subject: "chinese",
      gradingParadigm: "rubric_band_essay",
      subquestion: sq,
      rubric: makeRubric(sq, { gradingParadigm: "rubric_band_essay" }),
      studentTranscription: "",
      pointDecisions: [
        { pointId: "d1", status: "satisfied", awardedScore: 14, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "d2", status: "satisfied", awardedScore: 13, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "d3", status: "satisfied", awardedScore: 11, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" }
      ],
      bandAssessment: {
        selectedBandId: "band_2", // 43-50, but raw sum is 38 -> inconsistency!
        estimatedWordCount: 785 // within 770-810 boundary -> threshold audit!
      }
    });

    expect(out).not.toBeNull();
    expect(out!.extraConflictTriggers).toContain("band_score_inconsistency");
    expect(out!.extraConflictTriggers).toContain("word_count_threshold_audit");
    expect(out!.findings.some((f) => f.kind === "band_inconsistency" && f.requiresHumanReview)).toBe(true);
    expect(out!.findings.some((f) => f.kind === "word_count_boundary" && f.requiresHumanReview)).toBe(true);
  });

  it("supports deductAmount on globalDeductions and skips word audit when globalDeductions is explicitly empty", () => {
    const fixedDeduct = evaluateChineseEssayGlobalDeductions({
      rawScore: 14,
      maxScore: 15,
      wordCount: 100,
      missingTitle: true,
      globalDeductions: [
        { id: "t", kind: "missing_title", description: "缺题扣2分", params: { deductAmount: 2 }, maxDeduct: 2 },
        { id: "w", kind: "word_count_shortfall", description: "不足120字扣2分", params: { minWords: 120, deductAmount: 2 }, maxDeduct: 2 }
      ]
    });
    expect(fixedDeduct.missingTitleDeduction).toBe(2);
    expect(fixedDeduct.wordCountShortfallDeduction).toBe(2);
    expect(fixedDeduct.finalScore).toBe(10);

    const noWordRuleSq = makeSubquestion({
      id: "essay-no-wc",
      title: "微写作",
      maxScore: 15,
      finalAnswerPolicy: "process_required",
      scoringAggregation: "band_matrix",
      globalDeductions: []
    });
    const out = chineseVerifierPlugin.auditSubjectiveResponse?.({
      subject: "chinese",
      gradingParadigm: "rubric_band_essay",
      subquestion: noWordRuleSq,
      rubric: makeRubric(noWordRuleSq, { gradingParadigm: "rubric_band_essay" }),
      studentTranscription: "",
      pointDecisions: [],
      bandAssessment: { estimatedWordCount: 148 }
    });
    expect(out?.extraConflictTriggers ?? []).not.toContain("word_count_threshold_audit");
  });
});
