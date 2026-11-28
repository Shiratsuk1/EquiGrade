import { describe, expect, it } from "vitest";
import type { Rubric, ScorePoint, SubquestionRubric } from "../../../shared/types.js";
import MATH_SUBJECT_PACK, { MATH_SUBJECT_PACK as NAMED_MATH_PACK } from "../../../shared/subjectPacks/packs/math.js";
import mathVerifierPlugin, {
  auditMathProofPremises,
  compareImplicitEquations,
  detectIntervalBracketAmbiguity,
  evaluateMathScalar,
  parseMathIntervalUnion,
  parseOrderedMathTuple,
  parsePeriodicMathSolution,
  verifyMathExpressionAgainstRules
} from "./mathVerifier.js";

function makeMathSubquestion(overrides: Partial<SubquestionRubric> = {}): SubquestionRubric {
  return {
    id: "sq-1",
    title: "(1)",
    maxScore: 5,
    finalAnswerPolicy: "full_credit",
    finalAnswers: [{ expression: "(-1, 3]" }],
    scorePoints: [
      { id: "P1", title: "结果", description: "", score: 5, type: "result", expected: "(-1, 3]" }
    ],
    deductions: [],
    ...overrides
  };
}

describe("Math Pika Subject Pack & Verifier", () => {
  it("exports valid pika_v1 math subject pack metadata", () => {
    expect(MATH_SUBJECT_PACK).toBe(NAMED_MATH_PACK);
    expect(MATH_SUBJECT_PACK.packVersion).toBe("pika_v1");
    expect(MATH_SUBJECT_PACK.id).toBe("math");
    expect(MATH_SUBJECT_PACK.supportedParadigms).toEqual(["atomic_blank", "stepwise_derivation", "visual_diagram"]);
    expect(MATH_SUBJECT_PACK.defaultScoringAggregation).toBe("best_of_paths");
    expect(MATH_SUBJECT_PACK.verifierPolicy.supportsIntervalAndSet).toBe(true);
    expect(MATH_SUBJECT_PACK.stageAxiomsByParadigm?.stepwise_derivation?.rubricBuild).toContain("process_required");
  });

  it("evaluates extended constant math scalars including logs, abs, pi, e, radicals, and infinity", () => {
    expect(evaluateMathScalar("\\infty")).toBe(Infinity);
    expect(evaluateMathScalar("-\\infty")).toBe(-Infinity);
    expect(evaluateMathScalar("\\log_{2}{8}")).toBeCloseTo(3, 8);
    expect(evaluateMathScalar("\\log_3(9)")).toBeCloseTo(2, 8);
    expect(evaluateMathScalar("\\ln(e^2)")).toBeCloseTo(2, 8);
    expect(evaluateMathScalar("|-3.5|")).toBeCloseTo(3.5, 8);
    expect(evaluateMathScalar("\\frac{\\sqrt{8}}{2}")).toBeCloseTo(Math.SQRT2, 8);
  });

  it("strictly distinguishes open vs closed interval endpoints while accepting equivalent inequalities & set-builders", () => {
    const ref = [{ expression: "(-1, 3]" }];

    // Equivalent forms
    expect(verifyMathExpressionAgainstRules("-1 < x \\le 3", ref).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("\\{x \\mid -1 < x \\le 3\\}", ref).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("x \\in (-1, 3]", ref).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("x > -1 且 x <= 3", ref).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("3 \\ge x > -1", ref).status).toBe("equivalent");

    // Strict bracket open/closed mismatch
    const leftFlip = verifyMathExpressionAgainstRules("[-1, 3]", ref);
    expect(leftFlip.status).toBe("contradictory");
    expect(leftFlip.bracketFlipDetected).toBe(true);
    expect(leftFlip.reason).toContain("左端点开闭不一致");

    const rightFlip = verifyMathExpressionAgainstRules("(-1, 3)", ref);
    expect(rightFlip.status).toBe("contradictory");
    expect(rightFlip.bracketFlipDetected).toBe(true);
    expect(rightFlip.reason).toContain("右端点开闭不一致");

    // Unions, set difference, and empty set
    expect(
      verifyMathExpressionAgainstRules("x < 1 或 x \\ge 2", [{ expression: "(-\\infty, 1) \\cup [2, +\\infty)" }]).status
    ).toBe("equivalent");
    expect(
      verifyMathExpressionAgainstRules("x \\neq 1 且 x \\neq 2", [{ expression: "R \\setminus \\{1, 2\\}" }]).status
    ).toBe("equivalent");
    expect(
      verifyMathExpressionAgainstRules("(-\\infty, 1] \\cup (1, 3)", [{ expression: "(-\\infty, 3)" }]).status
    ).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("\\emptyset", [{ expression: "\\varnothing" }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("无解", [{ expression: "\\varnothing" }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("(0, 1)", [{ expression: "\\varnothing" }]).status).toBe("contradictory");

    // Bracket ambiguity detector flags candidates that flip open/closed status
    expect(detectIntervalBracketAmbiguity("[-1, 3]", ["(-1, 3]"], ref)).toBe(true);
    expect(detectIntervalBracketAmbiguity("(-1, 4]", ["(-1, 5]"], ref)).toBe(false);
    expect(parseMathIntervalUnion("x \\neq 0")).toHaveLength(2);
  });

  it("verifies unordered sets, multi-root answers, and ordered coordinate/vector tuples accurately", () => {
    // Unordered sets & multi-roots
    expect(verifyMathExpressionAgainstRules("{-2, 1}", [{ expression: "{1, -2}" }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("x = -2 或 x = 1", [{ expression: "{1, -2}" }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("0, \\pm 1", [{ expression: "\\{-1, 0, 1\\}" }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("x = 1", [{ expression: "{1, -2}" }]).status).toBe("contradictory");
    expect(verifyMathExpressionAgainstRules("{1, -2, 3}", [{ expression: "{1, -2}" }]).status).toBe("contradictory");

    // Ordered tuples: order strictly matters!
    expect(verifyMathExpressionAgainstRules("(2, -3)", [{ expression: "(2, -3)" }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("\\vec{a} = (2, -3)", [{ expression: "(2, -3)" }], { mathAnswerKind: "tuple" }).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("(-3, 2)", [{ expression: "(2, -3)" }], { mathAnswerKind: "tuple" }).status).toBe("contradictory");
    expect(verifyMathExpressionAgainstRules("(1, 3, 2)", [{ expression: "(1, 2, 3)" }]).status).toBe("contradictory");
    expect(parseOrderedMathTuple("P(1/2, \\sqrt{3}/2)")?.elements).toHaveLength(2);
  });

  it("verifies periodic trigonometric general solutions and periodic intervals with k∈Z constraint checking", () => {
    const refPoint = [{ expression: "2k\\pi + \\frac{\\pi}{6}, k \\in \\mathbb{Z}" }];

    // Phase shift by integer multiple of period & different integer parameter name `n`
    expect(verifyMathExpressionAgainstRules("2k\\pi - \\frac{11\\pi}{6}, k \\in \\mathbb{Z}", refPoint).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("\\frac{\\pi}{6} + 2n\\pi (n \\in Z)", refPoint).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("\\frac{12k+1}{6}\\pi, k \\in Z", refPoint).status).toBe("equivalent");

    // Multi-branch merging: `2kπ + π/6 或 2kπ + 7π/6` === `kπ + π/6`
    expect(
      verifyMathExpressionAgainstRules(
        "2k\\pi + \\frac{\\pi}{6} 或 2k\\pi + \\frac{7\\pi}{6}, k \\in \\mathbb{Z}",
        [{ expression: "k\\pi + \\frac{\\pi}{6}, k \\in \\mathbb{Z}" }]
      ).status
    ).toBe("equivalent");

    // Period mismatch (`2kπ` vs `kπ`)
    expect(
      verifyMathExpressionAgainstRules("2k\\pi + \\frac{\\pi}{4}, k \\in \\mathbb{Z}", [{ expression: "k\\pi + \\frac{\\pi}{4}, k \\in \\mathbb{Z}" }]).status
    ).toBe("contradictory");

    // Missing integer declaration `k ∈ Z` when reference specifies it
    const missingZ = verifyMathExpressionAgainstRules("2k\\pi + \\frac{\\pi}{6}", refPoint);
    expect(missingZ.status).toBe("contradictory");
    expect(missingZ.missingIntegerConstraint).toBe(true);

    // Periodic intervals with open/closed sensitivity
    const refPeriodicInterval = [{ expression: "[2k\\pi - \\frac{\\pi}{3}, 2k\\pi + \\frac{\\pi}{6}], k \\in \\mathbb{Z}" }];
    expect(
      verifyMathExpressionAgainstRules("[2k\\pi + \\frac{5\\pi}{3}, 2k\\pi + \\frac{13\\pi}{6}] (k \\in Z)", refPeriodicInterval).status
    ).toBe("equivalent");
    const periodicBracketFlip = verifyMathExpressionAgainstRules("(2k\\pi - \\frac{\\pi}{3}, 2k\\pi + \\frac{\\pi}{6}], k \\in \\mathbb{Z}", refPeriodicInterval);
    expect(periodicBracketFlip.status).toBe("contradictory");
    expect(periodicBracketFlip.bracketFlipDetected).toBe(true);
    expect(parsePeriodicMathSolution("k\\pi \\pm \\frac{\\pi}{6}, k \\in Z")?.branches).toHaveLength(2);
  });

  it("verifies implicit algebraic and conic equation equivalence up to non-zero scalar multiple", () => {
    expect(compareImplicitEquations("3x^2 + 4y^2 = 12", "\\frac{x^2}{4} + \\frac{y^2}{3} = 1")).toBe("equivalent");
    expect(compareImplicitEquations("2x - y + 1 = 0", "y = 2x + 1")).toBe("equivalent");
    expect(compareImplicitEquations("3x^2 + 4y^2 = 10", "\\frac{x^2}{4} + \\frac{y^2}{3} = 1")).toBe("contradictory");
    expect(
      verifyMathExpressionAgainstRules("3x^2 + 4y^2 = 12", [{ expression: "\\frac{x^2}{4} + \\frac{y^2}{3} = 1" }]).status
    ).toBe("equivalent");
    // Circle standard vs general form
    expect(
      verifyMathExpressionAgainstRules("x^2 + y^2 - 2y - 3 = 0", [{ expression: "x^2 + (y - 1)^2 = 4" }]).status
    ).toBe("equivalent");
    // Punctured interval equivalence
    expect(
      verifyMathExpressionAgainstRules("-2 \\le x \\le 4 且 x \\neq 1", [{ expression: "[-2, 1) \\cup (1, 4]" }]).status
    ).toBe("equivalent");
  });

  it("defers plain scalar/choice blanks cleanly to default precheck (returns null)", () => {
    const scalarSq = makeMathSubquestion({ finalAnswers: [{ expression: "4\\sqrt{2}" }] });
    expect(
      mathVerifierPlugin.verifyAtomicAnswer?.({
        subject: "math",
        gradingParadigm: "atomic_blank",
        studentExpr: "2\\sqrt{8}",
        rules: scalarSq.finalAnswers,
        subquestion: scalarSq
      })
    ).toBeNull();
  });

  it("audits proof prerequisites for line-plane perpendicularity and mathematical induction", () => {
    const perpPoints: ScorePoint[] = [
      {
        id: "P1",
        title: "证明线面垂直",
        description: "证 PA ⊥ 平面 ABCD",
        score: 6,
        type: "text",
        pointKind: "proof_step",
        expected: "PA ⊥ AB, PA ⊥ AD, AB ∩ AD = A, AB ⊂ 平面 ABCD, AD ⊂ 平面 ABCD"
      }
    ];
    const missingIntersect = auditMathProofPremises({
      studentLines: ["因为 PA ⊥ AB，PA ⊥ AD", "所以 PA ⊥ 平面 ABCD"],
      scorePoints: perpPoints
    });
    expect(missingIntersect.detectedTheoremFamilies).toContain("line_plane_perpendicular");
    expect(missingIntersect.missingPremises.some((m) => m.includes("相交"))).toBe(true);

    const indPoints: ScorePoint[] = [
      {
        id: "P1",
        title: "数学归纳法证明",
        description: "用数学归纳法证明不等式",
        score: 6,
        type: "text",
        pointKind: "proof_step",
        expected: "n=1成立；假设n=k成立，证n=k+1成立"
      }
    ];
    const missingBase = auditMathProofPremises({
      studentLines: ["假设 n=k 时成立", "当 n=k+1 时推得成立"],
      scorePoints: indPoints
    });
    expect(missingBase.detectedTheoremFamilies).toContain("mathematical_induction");
    expect(missingBase.missingPremises.some((m) => m.includes("奠基"))).toBe(true);
  });

  it("audits proof prerequisites and detects conclusion-only short-circuiting", () => {
    const proofPoints: ScorePoint[] = [
      {
        id: "P1",
        title: "证明线面平行",
        description: "证明 AE // 平面 BDF",
        score: 6,
        type: "text",
        pointKind: "proof_step",
        expected: "AE // FM，AE ⊄ 平面 BDF，FM ⊂ 平面 BDF",
        requiredPremises: ["线在面外", "线在面内", "两线平行"]
      }
    ];

    // Conclusion-only copy-paste
    const copyOnly = auditMathProofPremises({
      studentLines: ["所以 AE // 平面 BDF"],
      scorePoints: proofPoints
    });
    expect(copyOnly.conclusionOnlyDetected).toBe(true);
    expect(copyOnly.requiresStrictProcessAudit).toBe(true);
    expect(copyOnly.missingPremises.length).toBeGreaterThanOrEqual(2);

    // Complete 3-element proof
    const completeProof = auditMathProofPremises({
      studentLines: [
        "取 BD 中点 M，连接 FM",
        "因为 AE // FM，且 AE ⊄ 平面 BDF，FM ⊂ 平面 BDF",
        "所以 AE // 平面 BDF"
      ],
      scorePoints: proofPoints
    });
    expect(completeProof.conclusionOnlyDetected).toBe(false);
    expect(completeProof.detectedTheoremFamilies).toContain("line_plane_parallel");
  });

  it("integrates via mathVerifierPlugin for both atomic verification and proof auditing", () => {
    const sq = makeMathSubquestion({ finalAnswers: [{ expression: "(-1, 3]" }] });
    const atomicOut = mathVerifierPlugin.verifyAtomicAnswer?.({
      subject: "math",
      gradingParadigm: "atomic_blank",
      studentExpr: "[-1, 3]",
      ambiguousCandidates: ["(-1, 3]", "[-1, 3]"],
      rules: sq.finalAnswers,
      subquestion: sq
    });
    expect(atomicOut).not.toBeNull();
    expect(atomicOut?.summary.effectiveMatchStatus).toBe("contradictory");
    expect(atomicOut?.summary.matchingCandidates).toEqual(["(-1, 3]"]);
    expect(atomicOut?.extraConflictTriggers).toContain("score_sensitive_ambiguity");

    // Proof subjective audit plugin
    const proofSq = makeMathSubquestion({
      finalAnswerPolicy: "process_required",
      maxScore: 6,
      scorePoints: [
        {
          id: "P1",
          title: "证明线面平行",
          description: "证 AE // 平面 BDF",
          score: 6,
          type: "text",
          pointKind: "proof_step",
          expected: "AE // FM, AE ⊄ 平面 BDF, FM ⊂ 平面 BDF",
          requiredPremises: ["线在面外", "线在面内"]
        }
      ]
    });
    const dummyRubric: Rubric = {
      title: "立体几何证明",
      recognizedQuestionText: "证明 AE // 平面 BDF",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "math",
      gradingParadigm: "stepwise_derivation",
      totalScore: 6,
      subquestions: [proofSq],
      warnings: []
    };
    const auditOut = mathVerifierPlugin.auditSubjectiveResponse?.({
      subject: "math",
      gradingParadigm: "stepwise_derivation",
      subquestion: proofSq,
      rubric: dummyRubric,
      studentTranscription: "AE // 平面 BDF",
      pointDecisions: [
        {
          pointId: "P1",
          status: "satisfied",
          awardedScore: 6,
          hasPartialScore: false,
          evidenceQuote: "AE // 平面 BDF",
          reason: "",
          confidence: 0.9,
          requiresReview: false,
          reviewReason: ""
        }
      ]
    });
    expect(auditOut?.findings.some((f) => f.kind === "proof_premise_missing" && f.requiresHumanReview)).toBe(true);
  });
});
