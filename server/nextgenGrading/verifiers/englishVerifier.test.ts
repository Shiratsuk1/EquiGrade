import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionRubric } from "../../../shared/types.js";
import {
  ENGLISH_APPLICATION_FIVE_BAND_MATRIX,
  ENGLISH_CONTINUATION_FIVE_BAND_MATRIX,
  ENGLISH_SUBJECT_PACK
} from "../../../shared/subjectPacks/packs/english.js";
import {
  countEnglishWords,
  detectCursiveConfusionPairs,
  englishVerifierPlugin,
  parseErrorCorrectionOperation,
  verifyEnglishChoiceOrBoolean,
  verifyEnglishErrorCorrection,
  verifyEnglishSpellingOrGrammarBlank
} from "./englishVerifier.js";

function makeSubquestion(overrides: Partial<SubquestionRubric> = {}): SubquestionRubric {
  return {
    id: "q1",
    title: "英语填空",
    maxScore: 1.5,
    finalAnswerPolicy: "full_credit",
    finalAnswers: [],
    scorePoints: [],
    deductions: [],
    ...overrides
  };
}

function makeRubric(subquestion: SubquestionRubric, overrides: Partial<Rubric> = {}): Rubric {
  return {
    title: "英语测试题",
    recognizedQuestionText: "Answer the question",
    version: 1,
    status: "saved",
    questionType: "large",
    subject: "english",
    gradeLevel: "high",
    gradingParadigm: "rubric_band_essay",
    totalScore: subquestion.maxScore,
    subquestions: [subquestion],
    warnings: [],
    ...overrides
  };
}

describe("ENGLISH_SUBJECT_PACK", () => {
  it("conforms to pika_v1 contract with four_line_english and A-G choice policy", () => {
    expect(ENGLISH_SUBJECT_PACK.packVersion).toBe("pika_v1");
    expect(ENGLISH_SUBJECT_PACK.id).toBe("english");
    expect(ENGLISH_SUBJECT_PACK.defaultPaperStyleByParadigm?.rubric_band_essay).toBe("four_line_english");
    expect(ENGLISH_SUBJECT_PACK.verifierPolicy.defaultChoiceDomainPattern).toBe("^[A-G]{1,7}$");
    expect(ENGLISH_SUBJECT_PACK.verifierPolicy.caseSensitiveLiteral).toBe(true);
    expect(ENGLISH_SUBJECT_PACK.rendererPolicy.autoDetectInlineFormula).toBe(false);
    expect(ENGLISH_SUBJECT_PACK.defaultWordCountRules?.application_15?.minWords).toBe(60);
    expect(ENGLISH_SUBJECT_PACK.defaultWordCountRules?.continuation_25?.minWords).toBe(130);
  });
});

describe("verifyEnglishChoiceOrBoolean (7-choose-5 A-G and T/F)", () => {
  it("supports A-G extended choices including G and disambiguates F from boolean", () => {
    const matchG = verifyEnglishChoiceOrBoolean("(g)", [{ expression: "G" }], {
      choiceDomainPattern: "^[A-G]$"
    });
    expect(matchG?.domain).toBe("choice");
    expect(matchG?.status).toBe("equivalent");

    const matchF = verifyEnglishChoiceOrBoolean("F", [{ expression: "F" }], {
      choiceDomainPattern: "^[A-G]$"
    });
    expect(matchF?.domain).toBe("choice");
    expect(matchF?.status).toBe("equivalent");

    const outOfDomain = verifyEnglishChoiceOrBoolean("H", [{ expression: "G" }], {
      choiceDomainPattern: "^[A-G]$"
    });
    expect(outOfDomain?.status).toBe("contradictory");
    expect(outOfDomain?.outOfDomain).toBe(true);
  });

  it("supports T/F boolean blanks and rejects out-of-domain symbols", () => {
    const okTrue = verifyEnglishChoiceOrBoolean("True", [{ expression: "T" }]);
    expect(okTrue?.domain).toBe("boolean");
    expect(okTrue?.status).toBe("equivalent");

    const wrongFalse = verifyEnglishChoiceOrBoolean("F", [{ expression: "T" }]);
    expect(wrongFalse?.domain).toBe("boolean");
    expect(wrongFalse?.status).toBe("contradictory");

    const invalid = verifyEnglishChoiceOrBoolean("B", [{ expression: "T" }], {
      choiceDomainPattern: "^(T|F)$"
    });
    expect(invalid?.status).toBe("contradictory");
    expect(invalid?.outOfDomain).toBe(true);
  });

  it("does not misclassify lowercase article 'a' as a choice option", () => {
    const res = verifyEnglishChoiceOrBoolean("a", [{ expression: "a" }]);
    expect(res).toBeNull();
  });
});

describe("verifyEnglishSpellingOrGrammarBlank & cursive confusion signals", () => {
  it("enforces strict case sensitivity for sentence-initial words and proper nouns", () => {
    const lowerWrong = verifyEnglishSpellingOrGrammarBlank("having", [{ expression: "Having" }]);
    expect(lowerWrong.status).toBe("contradictory");
    expect(lowerWrong.caseMismatchOnly).toBe(true);
    expect(lowerWrong.vetoReason).toContain("大小写");

    const exact = verifyEnglishSpellingOrGrammarBlank("Having", [{ expression: "Having" }]);
    expect(exact.status).toBe("equivalent");

    const caseInsensitive = verifyEnglishSpellingOrGrammarBlank("having", [{ expression: "Having" }], {
      caseSensitive: false
    });
    expect(caseInsensitive.status).toBe("equivalent");
  });

  it("accepts controlled UK/US spelling equivalents while preserving case rules", () => {
    const lowerPair = verifyEnglishSpellingOrGrammarBlank("colour", [{ expression: "color" }]);
    expect(lowerPair.status).toBe("equivalent");
    expect(lowerPair.usedUkUsEquivalents).toEqual([{ studentWord: "colour", referenceWord: "color" }]);

    const capPair = verifyEnglishSpellingOrGrammarBlank("Colour", [{ expression: "Color" }]);
    expect(capPair.status).toBe("equivalent");

    const badCaseUkUs = verifyEnglishSpellingOrGrammarBlank("colour", [{ expression: "Color" }]);
    expect(badCaseUkUs.status).toBe("contradictory");
    expect(badCaseUkUs.caseMismatchOnly).toBe(true);

    const phrasePair = verifyEnglishSpellingOrGrammarBlank("favourite centre", [{ expression: "favorite center" }]);
    expect(phrasePair.status).toBe("equivalent");
    expect(phrasePair.usedUkUsEquivalents).toHaveLength(2);

    const commaPair = verifyEnglishSpellingOrGrammarBlank("analyse, colour", [{ expression: "analyze, color" }]);
    expect(commaPair.status).toBe("equivalent");
    expect(commaPair.usedUkUsEquivalents).toHaveLength(2);
  });

  it("never washes out missing-letter typos and flags cursive confusion pairs for Stage 3 micro-crop review", () => {
    const missingLetter = verifyEnglishSpellingOrGrammarBlank("studnt", [{ expression: "student" }]);
    expect(missingLetter.status).toBe("contradictory");
    expect(missingLetter.vetoReason).toContain("拼写零容错");

    // Cursive confusions: u/n, a/o, r/v, e/c, cl/d, m/rn
    expect(detectCursiveConfusionPairs("snn", "sun").map((h) => h.pairLabel)).toEqual(["u/n"]);
    expect(detectCursiveConfusionPairs("calor", "color").map((h) => h.pairLabel)).toEqual(["a/o"]);
    expect(detectCursiveConfusionPairs("vead", "read").map((h) => h.pairLabel)).toEqual(["r/v"]);
    expect(detectCursiveConfusionPairs("studcnt", "student").map((h) => h.pairLabel)).toEqual(["e/c"]);
    expect(detectCursiveConfusionPairs("cloor", "door").map((h) => h.pairLabel)).toEqual(["cl/d"]);
    expect(detectCursiveConfusionPairs("rnake", "make").map((h) => h.pairLabel)).toEqual(["m/rn"]);

    const sq = makeSubquestion({
      finalAnswers: [{ expression: "student" }],
      literalMatchPolicy: "case_sensitive_literal"
    });
    const out = englishVerifierPlugin.verifyAtomicAnswer?.({
      subject: "english",
      gradingParadigm: "atomic_blank",
      studentExpr: "studcnt",
      rules: sq.finalAnswers,
      subquestion: sq
    });
    expect(out?.summary.effectiveMatchStatus).toBe("contradictory");
    expect(out?.extraConflictTriggers).toContain("score_sensitive_ambiguity");
    expect(out?.advisoryNotes?.[0]).toContain("e/c");
  });
});

describe("parseErrorCorrectionOperation & verifyEnglishErrorCorrection (短文改错)", () => {
  it("parses and verifies delete, insert (^), and replace (->) tuples strictly", () => {
    expect(parseErrorCorrectionOperation("\\the")).toMatchObject({ kind: "delete", oldWord: "the" });
    expect(parseErrorCorrectionOperation("~~the~~")).toMatchObject({ kind: "delete", oldWord: "the" });
    expect(parseErrorCorrectionOperation("^to")).toMatchObject({ kind: "insert", newWord: "to" });
    expect(parseErrorCorrectionOperation("want^to")).toMatchObject({ kind: "insert", anchorWord: "want", newWord: "to" });
    expect(parseErrorCorrectionOperation("go -> went")).toMatchObject({ kind: "replace", oldWord: "go", newWord: "went" });
    expect(parseErrorCorrectionOperation("把 go 改为 went")).toMatchObject({ kind: "replace", oldWord: "go", newWord: "went" });

    // Correct tuple matches
    expect(verifyEnglishErrorCorrection("~~the~~", [{ expression: "\\the" }])?.status).toBe("equivalent");
    expect(verifyEnglishErrorCorrection("the\\", [{ expression: "\\the" }])?.status).toBe("equivalent");
    expect(verifyEnglishErrorCorrection("添加 to", [{ expression: "^to" }])?.status).toBe("equivalent");
    expect(verifyEnglishErrorCorrection("~~go~~ went", [{ expression: "go -> went" }])?.status).toBe("equivalent");
    expect(verifyEnglishErrorCorrection("go\\ -> went", [{ expression: "go -> went" }])?.status).toBe("equivalent");
    expect(verifyEnglishErrorCorrection("go\\→went", [{ expression: "go -> went" }])?.status).toBe("equivalent");
    expect(verifyEnglishErrorCorrection("colour -> colours", [{ expression: "color -> colors" }])?.status).toBe("equivalent");

    // Missing marker symbol or wrong op kind -> contradictory
    const missingCaret = verifyEnglishErrorCorrection("to", [{ expression: "^to" }]);
    expect(missingCaret?.status).toBe("contradictory");
    expect(missingCaret?.vetoReason).toContain("^");

    const missingOldWord = verifyEnglishErrorCorrection("went", [{ expression: "go -> went" }]);
    expect(missingOldWord?.status).toBe("contradictory");

    const wrongOp = verifyEnglishErrorCorrection("^the", [{ expression: "\\the" }]);
    expect(wrongOp?.status).toBe("contradictory");
  });
});

describe("English 15-pt Application & 25-pt Continuation Essay Audits", () => {
  it("counts English words deterministically while excluding struck-out text", () => {
    const wc = countEnglishWords("Dear Tom, I don't think ~~very bad~~ this well-known event starts at 8:00.");
    // Dear(1) Tom(2) I(3) don't(4) think(5) this(6) well-known(7) event(8) starts(9) at(10) 8:00(11)
    expect(wc).toBe(11);
  });

  it("audits 15-pt application writing word-count boundary (<60 / 55-65) and band inconsistency", () => {
    const sq = makeSubquestion({
      id: "app-1",
      title: "应用文写作（15分）",
      maxScore: 15,
      finalAnswerPolicy: "process_required",
      scoringAggregation: "band_matrix",
      bandDefinitions: [...ENGLISH_APPLICATION_FIVE_BAND_MATRIX],
      scorePoints: [
        { id: "c1", title: "要点覆盖", description: "", score: 5, type: "text", expected: "", pointKind: "rubric_dimension" },
        { id: "c2", title: "词汇语法", description: "", score: 5, type: "text", expected: "", pointKind: "rubric_dimension" },
        { id: "c3", title: "连贯得体", description: "", score: 5, type: "text", expected: "", pointKind: "rubric_dimension" }
      ]
    });
    const out = englishVerifierPlugin.auditSubjectiveResponse?.({
      subject: "english",
      gradingParadigm: "rubric_band_essay",
      subquestion: sq,
      rubric: makeRubric(sq, { title: "应用文书信" }),
      studentTranscription: "",
      pointDecisions: [
        { pointId: "c1", status: "satisfied", awardedScore: 4, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "c2", status: "satisfied", awardedScore: 3, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "c3", status: "satisfied", awardedScore: 3, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" }
      ],
      bandAssessment: {
        selectedBandId: "band_5", // 13-15, but raw sum is 10 -> inconsistency!
        estimatedWordCount: 58 // in 55-65 boundary AND <60
      }
    });

    expect(out?.extraConflictTriggers).toContain("band_score_inconsistency");
    expect(out?.extraConflictTriggers).toContain("word_count_threshold_audit");
    expect(out?.findings.some((f) => f.kind === "word_count_boundary" && f.severity === "warning")).toBe(true);
  });

  it("caps 25-pt continuation essay on opening-sentence disconnect and flags <130 word boundary", () => {
    const sq = makeSubquestion({
      id: "cont-1",
      title: "读后续写（25分）",
      maxScore: 25,
      finalAnswerPolicy: "process_required",
      scoringAggregation: "band_matrix",
      bandDefinitions: [...ENGLISH_CONTINUATION_FIVE_BAND_MATRIX],
      scorePoints: [
        { id: "p1", title: "首句衔接与剧情推进", description: "与所给两段首句衔接合理", score: 10, type: "text", expected: "", pointKind: "rubric_dimension" },
        { id: "p2", title: "词汇语法丰富准确", description: "", score: 10, type: "text", expected: "", pointKind: "rubric_dimension" },
        { id: "p3", title: "篇章连贯", description: "", score: 5, type: "text", expected: "", pointKind: "rubric_dimension" }
      ]
    });

    const partialDisconnect = englishVerifierPlugin.auditSubjectiveResponse?.({
      subject: "english",
      gradingParadigm: "rubric_band_essay",
      subquestion: sq,
      rubric: makeRubric(sq, { title: "读后续写" }),
      studentTranscription: "",
      pointDecisions: [
        { pointId: "p1", status: "not_satisfied", awardedScore: 4, hasPartialScore: true, evidenceQuote: "", reason: "第二段与给定首句衔接断层", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "p2", status: "satisfied", awardedScore: 9, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "p3", status: "satisfied", awardedScore: 4, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" }
      ],
      bandAssessment: {
        selectedBandId: "band_4",
        estimatedWordCount: 128 // in 125-135 boundary AND <130
      }
    });

    expect(partialDisconnect?.extraConflictTriggers).toContain("word_count_threshold_audit");
    expect(partialDisconnect?.findings.some((f) => f.severity === "cap_score" && f.capMaxScore === 15)).toBe(true);

    const severeOffTopic = englishVerifierPlugin.auditSubjectiveResponse?.({
      subject: "english",
      gradingParadigm: "rubric_band_essay",
      subquestion: sq,
      rubric: makeRubric(sq, { title: "读后续写" }),
      studentTranscription: "",
      pointDecisions: [
        { pointId: "p1", status: "not_satisfied", awardedScore: 2, hasPartialScore: true, evidenceQuote: "", reason: "严重抄袭原文", confidence: 0.9, requiresReview: false, reviewReason: "" }
      ],
      bandAssessment: {
        selectedBandId: "band_2",
        estimatedWordCount: 145,
        offTopicSeverity: "severe"
      }
    });
    expect(severeOffTopic?.findings.some((f) => f.severity === "cap_score" && f.capMaxScore === 10)).toBe(true);
  });

  it("does NOT trigger word_count_threshold_audit or human review for unambiguously short essays far below threshold (Bug G)", () => {
    const appSq = makeSubquestion({
      id: "app-short",
      title: "应用文写作（15分）",
      maxScore: 15,
      finalAnswerPolicy: "process_required",
      scoringAggregation: "band_matrix",
      bandDefinitions: [...ENGLISH_APPLICATION_FIVE_BAND_MATRIX],
      globalDeductions: [
        {
          id: "gd_word_count",
          kind: "word_count_shortfall",
          description: "词数少于 60 词扣 2 分",
          params: { minWords: 60, deductAmount: 2 },
          maxDeduct: 2
        }
      ],
      scorePoints: [
        { id: "c1", title: "要点覆盖", description: "", score: 6, type: "text", expected: "", pointKind: "rubric_dimension" },
        { id: "c2", title: "词汇语法", description: "", score: 6, type: "text", expected: "", pointKind: "rubric_dimension" },
        { id: "c3", title: "连贯得体", description: "", score: 3, type: "text", expected: "", pointKind: "rubric_dimension" }
      ]
    });
    const appOut = englishVerifierPlugin.auditSubjectiveResponse?.({
      subject: "english",
      gradingParadigm: "rubric_band_essay",
      subquestion: appSq,
      rubric: makeRubric(appSq, { title: "应用文书信" }),
      studentTranscription: "",
      pointDecisions: [
        { pointId: "c1", status: "not_satisfied", awardedScore: 2, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.95, requiresReview: false, reviewReason: "" },
        { pointId: "c2", status: "not_satisfied", awardedScore: 2, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.95, requiresReview: false, reviewReason: "" },
        { pointId: "c3", status: "not_satisfied", awardedScore: 1, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.95, requiresReview: false, reviewReason: "" }
      ],
      bandAssessment: {
        selectedBandId: "band_2",
        estimatedWordCount: 33 // unambiguously far below 60
      }
    });
    expect(appOut?.extraConflictTriggers ?? []).not.toContain("word_count_threshold_audit");
    expect(appOut?.extraReviewReasons ?? []).toHaveLength(0);
    expect(appOut?.findings.some((f) => f.kind === "word_count_boundary" && f.severity === "warning")).toBe(true);

    const contSq = makeSubquestion({
      id: "cont-short",
      title: "读后续写（25分）",
      maxScore: 25,
      finalAnswerPolicy: "process_required",
      scoringAggregation: "band_matrix",
      bandDefinitions: [...ENGLISH_CONTINUATION_FIVE_BAND_MATRIX],
      globalDeductions: [
        { id: "gd_off", kind: "off_topic_cap", description: "偏题封顶 10 分", params: { capMaxScore: 10 } },
        { id: "gd_wc", kind: "word_count_shortfall", description: "不足 130 词扣 2 分", params: { minWords: 130, deductAmount: 2 }, maxDeduct: 2 }
      ],
      scorePoints: [
        { id: "d1", title: "首句衔接", description: "", score: 10, type: "text", expected: "", pointKind: "rubric_dimension" },
        { id: "d2", title: "语言", description: "", score: 10, type: "text", expected: "", pointKind: "rubric_dimension" },
        { id: "d3", title: "连贯", description: "", score: 5, type: "text", expected: "", pointKind: "rubric_dimension" }
      ]
    });
    const contOut = englishVerifierPlugin.auditSubjectiveResponse?.({
      subject: "english",
      gradingParadigm: "rubric_band_essay",
      subquestion: contSq,
      rubric: makeRubric(contSq, { title: "读后续写" }),
      studentTranscription: "",
      pointDecisions: [
        { pointId: "d1", status: "not_satisfied", awardedScore: 0, hasPartialScore: true, evidenceQuote: "", reason: "严重偏题", confidence: 0.95, requiresReview: false, reviewReason: "" },
        { pointId: "d2", status: "not_satisfied", awardedScore: 4, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.95, requiresReview: false, reviewReason: "" },
        { pointId: "d3", status: "not_satisfied", awardedScore: 0, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.95, requiresReview: false, reviewReason: "" }
      ],
      bandAssessment: {
        selectedBandId: "band_1",
        estimatedWordCount: 56, // unambiguously far below 130
        offTopicSeverity: "severe"
      }
    });
    expect(contOut?.extraConflictTriggers ?? []).not.toContain("word_count_threshold_audit");
    expect(contOut?.extraReviewReasons ?? []).toHaveLength(0);
    expect(contOut?.findings.some((f) => f.severity === "cap_score" && f.capMaxScore === 10)).toBe(true);

    // When severe off-topic cap overrides a high model score (>10), human review IS requested
    const contOverride = englishVerifierPlugin.auditSubjectiveResponse?.({
      subject: "english",
      gradingParadigm: "rubric_band_essay",
      subquestion: contSq,
      rubric: makeRubric(contSq, { title: "读后续写" }),
      studentTranscription: "",
      pointDecisions: [
        { pointId: "d1", status: "satisfied", awardedScore: 6, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "d2", status: "satisfied", awardedScore: 8, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" },
        { pointId: "d3", status: "satisfied", awardedScore: 4, hasPartialScore: true, evidenceQuote: "", reason: "", confidence: 0.9, requiresReview: false, reviewReason: "" }
      ],
      bandAssessment: {
        selectedBandId: "band_4",
        estimatedWordCount: 150,
        offTopicSeverity: "severe"
      }
    });
    expect(contOverride?.findings.some((f) => f.severity === "cap_score" && f.capMaxScore === 10 && f.requiresHumanReview)).toBe(true);
  });

  it("audits English point_matching quote grounding for micro-translation", () => {
    const sq = makeSubquestion({
      id: "en-trans-1",
      title: "微句翻译",
      maxScore: 3,
      finalAnswerPolicy: "process_required",
      scorePoints: [
        { id: "k1", title: "固定搭配", description: "look forward to", score: 1.5, type: "text", expected: "look forward to", pointKind: "keypoint" }
      ]
    });
    const hallucinated = englishVerifierPlugin.auditSubjectiveResponse?.({
      subject: "english",
      gradingParadigm: "point_matching",
      subquestion: sq,
      rubric: makeRubric(sq, { gradingParadigm: "point_matching" }),
      studentTranscription: "I want to go home early today.",
      pointDecisions: [
        { pointId: "k1", status: "satisfied", awardedScore: 1.5, hasPartialScore: false, evidenceQuote: "looking forward to meeting you", reason: "命中", confidence: 0.9, requiresReview: false, reviewReason: "" }
      ]
    });
    expect(hallucinated?.extraConflictTriggers).toContain("keypoint_hallucination_audit");
  });
});
