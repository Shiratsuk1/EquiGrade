import { describe, expect, it } from "vitest";
import {
  findDamagedLatexControlPath,
  hasUnsafeLatexJsonEscape,
  repairLatexJsonEscapes,
  unsafeLatexJsonEscapePattern
} from "../shared/formulaProtocol.js";
import {
  GRADING_PARADIGMS,
  SCORING_AGGREGATIONS,
  SUBJECT_IDS,
  SUBJECT_PACKS,
  getSubjectPack,
  listSubjectPacks,
  resolveRubricProfile
} from "../shared/subjectPacks.js";
import type { AnswerEvidence, Rubric } from "../shared/types.js";
import { calculateGrade } from "./gradingEngine.js";
import {
  parseChemistryEquation,
  verifyChemistryAnswerAgainstRules,
  verifyChemistryEquation
} from "./nextgenGrading/chemistryVerifier.js";
import { verifyMathExpressionAgainstRules } from "./nextgenGrading/mathExpressionVerifier.js";
import { parseSymbolicPhysicsExpression } from "./nextgenGrading/symbolicEvaluator.js";
import { runSymbolicPrecheckForSubquestion } from "./nextgenGrading/symbolicPrecheck.js";
import { assertRubricIntegrity, rubricJsonSchema, rubricSchema } from "./schemas.js";

describe("Multi-subject L1/L2 foundation & G1-G5 end-to-end boundary suite", () => {
  it("registers all 9 subjects, 5 grading paradigms, 4 aggregations, and preserves legacy physics defaults", () => {
    expect(SUBJECT_IDS).toEqual([
      "physics",
      "math",
      "chemistry",
      "biology",
      "chinese",
      "english",
      "history",
      "politics",
      "geography"
    ]);
    expect(GRADING_PARADIGMS).toEqual([
      "atomic_blank",
      "stepwise_derivation",
      "point_matching",
      "visual_diagram",
      "rubric_band_essay"
    ]);
    expect(SCORING_AGGREGATIONS).toEqual([
      "sum_points",
      "any_k_cap",
      "best_of_paths",
      "band_matrix"
    ]);
    expect(listSubjectPacks()).toHaveLength(9);
    expect(getSubjectPack("chemistry").rendererPolicy.enableMhchem).toBe(true);
    expect(getSubjectPack("english").rendererPolicy.autoDetectInlineFormula).toBe(false);
    expect(SUBJECT_PACKS.physics.defaultFinalAnswerPolicy).toBe("full_credit");

    const legacyProfile = resolveRubricProfile({ questionType: "large" });
    expect(legacyProfile.subject).toBe("physics");
    expect(legacyProfile.gradingParadigm).toBe("stepwise_derivation");
    expect(legacyProfile.isExplicitMultiSubject).toBe(false);

    const mathProfile = resolveRubricProfile({
      questionType: "large",
      subject: "math",
      gradingParadigm: "stepwise_derivation"
    });
    expect(mathProfile.subject).toBe("math");
    expect(mathProfile.isExplicitMultiSubject).toBe(true);
  });

  it("G1: strictly enforces finalAnswerPolicy='process_required' on math proof questions (copying conclusion never gets full credit)", () => {
    expect(rubricJsonSchema.properties.subquestions.items.properties.finalAnswerPolicy.enum).toEqual([
      "full_credit",
      "process_required"
    ]);

    const mathProofRubric: Rubric = rubricSchema.parse({
      title: "18.立体几何线面平行证明",
      recognizedQuestionText: "证明：AE ∥ 平面 BDF",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "math",
      gradingParadigm: "stepwise_derivation",
      totalScore: 6,
      warnings: [],
      subquestions: [{
        id: "18-1",
        title: "(1)证明线面平行",
        maxScore: 6,
        finalAnswerPolicy: "process_required",
        finalAnswers: [{ expression: "AE \\parallel \\text{平面} BDF" }],
        scorePoints: [
          {
            id: "P1",
            title: "构造辅助线并证线线平行",
            description: "连接 OF 并利用中位线证得 AE // OF",
            score: 3,
            type: "formula",
            pointKind: "proof_step",
            expected: "AE // OF",
            requiredPremises: ["中点条件", "中位线定理"]
          },
          {
            id: "P2",
            title: "线在面内且线在面外条件",
            description: "明确写出 OF 在平面 BDF 内且 AE 不在平面 BDF 内",
            score: 2,
            type: "text",
            pointKind: "proof_step",
            expected: "OF \\subset BDF, AE \\not\\subset BDF"
          },
          {
            id: "P3",
            title: "线面平行判定定理结论",
            description: "由判定定理得出 AE // 平面 BDF",
            score: 1,
            type: "result",
            expected: "AE // 平面 BDF"
          }
        ],
        deductions: []
      }]
    });
    assertRubricIntegrity(mathProofRubric);

    const evidenceCopyOnly: AnswerEvidence = {
      lines: [
        { id: "L1", text: "由题易得 AE // 平面 BDF", region: [50, 50, 400, 120], status: "active", confidence: 0.99 }
      ],
      finalAnswers: [{ subquestionId: "18-1", lineId: "L1", expression: "AE // 平面 BDF", confidence: 0.99 }],
      ambiguities: []
    };

    // Even if the model marks finalAnswerStatus === "correct" because the student copied the printed conclusion,
    // the deterministic engine MUST NOT grant full credit (6) via shortcut.
    const copiedOnlyResult = calculateGrade({
      id: "math-proof-copy-conclusion",
      studentId: "S-MATH-01",
      fileName: "math-proof.png",
      rubric: mathProofRubric,
      evidence: evidenceCopyOnly,
      finalAnswerJudgements: [{
        subquestionId: "18-1",
        status: "correct",
        evidenceLineIds: ["L1"],
        studentAnswer: "AE // 平面 BDF",
        referenceAnswer: "AE // 平面 BDF",
        reason: "卷面写出了待证结论",
        confidence: 0.99
      }],
      decisions: [
        { subquestionId: "18-1", pointId: "P1", status: "not_present", evidenceLineIds: ["L1"], evidenceQuote: "", reason: "未证明线线平行", confidence: 0.98, requiresReview: false },
        { subquestionId: "18-1", pointId: "P2", status: "not_present", evidenceLineIds: ["L1"], evidenceQuote: "", reason: "未说明线在面内与面外", confidence: 0.98, requiresReview: false },
        { subquestionId: "18-1", pointId: "P3", status: "not_satisfied", awardedScore: 0, evidenceLineIds: ["L1"], evidenceQuote: "由题易得 AE // 平面 BDF", reason: "无前置推理仅抄写题干结论不得分", confidence: 0.99, requiresReview: false }
      ],
      modelName: "test-math-judge",
      durationMs: 25
    });

    expect(copiedOnlyResult.score).toBe(0);
    expect(copiedOnlyResult.score).toBeLessThan(mathProofRubric.totalScore);
    expect(copiedOnlyResult.subquestions[0]!.decisions.some((d) => d.scoringDisposition === "not_deducted_by_final_answer")).toBe(false);
  });

  it("G1: aggregates mutually exclusive math solution paths with best_of_paths without double-counting", () => {
    const multiPathRubric: Rubric = rubricSchema.parse({
      title: "19.解析几何一题多解",
      recognizedQuestionText: "求直线与椭圆交点弦长",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "math",
      gradingParadigm: "stepwise_derivation",
      totalScore: 8,
      warnings: [],
      subquestions: [{
        id: "19-1",
        title: "(1)求弦长",
        maxScore: 8,
        finalAnswerPolicy: "process_required",
        scoringAggregation: "best_of_paths",
        alternativePaths: [
          { pathId: "path_A", title: "路径A：几何法", scorePointIds: ["A1", "A2"] },
          { pathId: "path_B", title: "路径B：空间向量/解析联立法", scorePointIds: ["B1", "B2"] }
        ],
        finalAnswers: [{ expression: "2\\sqrt{5}" }],
        scorePoints: [
          { id: "A1", title: "几何法步骤1", description: "构造相似三角形", score: 4, type: "formula", expected: "step A1", pathId: "path_A" },
          { id: "A2", title: "几何法步骤2", description: "求出弦长", score: 4, type: "result", expected: "step A2", pathId: "path_A" },
          { id: "B1", title: "解析法步骤1", description: "联立方程韦达定理", score: 4, type: "formula", expected: "step B1", pathId: "path_B" },
          { id: "B2", title: "解析法步骤2", description: "弦长公式算得结果", score: 4, type: "result", expected: "step B2", pathId: "path_B" }
        ],
        deductions: []
      }]
    });
    assertRubricIntegrity(multiPathRubric);

    const ev: AnswerEvidence = {
      lines: [
        { id: "L1", text: "法一：几何法前半部分", region: [20, 20, 300, 80], status: "active", confidence: 0.97 },
        { id: "L2", text: "法二：联立方程+弦长公式完整得出答案", region: [20, 120, 300, 240], status: "active", confidence: 0.98 }
      ],
      finalAnswers: [{ subquestionId: "19-1", lineId: "L2", expression: "2\\sqrt{5}", confidence: 0.98 }],
      ambiguities: []
    };

    const result = calculateGrade({
      id: "math-best-of-paths",
      studentId: "S-MATH-02",
      fileName: "multipath.png",
      rubric: multiPathRubric,
      evidence: ev,
      finalAnswerJudgements: [{
        subquestionId: "19-1",
        status: "correct",
        evidenceLineIds: ["L2"],
        studentAnswer: "2\\sqrt{5}",
        referenceAnswer: "2\\sqrt{5}",
        reason: "路径B完整解出",
        confidence: 0.98
      }],
      decisions: [
        { subquestionId: "19-1", pointId: "A1", status: "satisfied", evidenceLineIds: ["L1"], evidenceQuote: "法一前半", reason: "路径A步骤1正确", confidence: 0.97, requiresReview: false },
        { subquestionId: "19-1", pointId: "A2", status: "not_present", evidenceLineIds: ["L1"], evidenceQuote: "", reason: "路径A未完成", confidence: 0.97, requiresReview: false },
        { subquestionId: "19-1", pointId: "B1", status: "satisfied", evidenceLineIds: ["L2"], evidenceQuote: "联立韦达", reason: "路径B步骤1正确", confidence: 0.98, requiresReview: false },
        { subquestionId: "19-1", pointId: "B2", status: "satisfied", evidenceLineIds: ["L2"], evidenceQuote: "2√5", reason: "路径B步骤2正确", confidence: 0.98, requiresReview: false }
      ],
      modelName: "test-math-judge",
      durationMs: 20
    });

    // Must deterministically select max(4, 8) = 8 and NEVER sum to 12.
    expect(result.score).toBe(8);
    expect(result.subquestions[0]!.score).toBe(8);
    expect(result.subquestions[0]!.selectedPathId).toBe("path_B");
    expect(result.subquestions[0]!.pathScores).toEqual([
      { pathId: "path_A", title: "路径A：几何法", score: 4, selected: false },
      { pathId: "path_B", title: "路径B：空间向量/解析联立法", score: 8, selected: true }
    ]);
    const a1 = result.subquestions[0]!.decisions.find((d) => d.pointId === "A1");
    expect(a1?.scoringDisposition).toBe("not_selected_alternative_path");
  });

  it("G1: caps humanities point-matching answers with any_k_cap (5 matched points x 2pts, cap 3 -> 6pts)", () => {
    const historyRubric: Rubric = rubricSchema.parse({
      title: "17.工业革命影响材料分析",
      recognizedQuestionText: "根据材料概括工业革命的主要影响（任答3点得6分）",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "history",
      gradingParadigm: "point_matching",
      totalScore: 6,
      warnings: [],
      subquestions: [{
        id: "17-1",
        title: "(1)主要影响",
        maxScore: 6,
        finalAnswerPolicy: "process_required",
        scoringAggregation: "any_k_cap",
        pointCapCount: 3,
        finalAnswers: [],
        scorePoints: [1, 2, 3, 4, 5].map((n) => ({
          id: `KP${n}`,
          title: `要点${n}`,
          description: `材料影响要点 ${n}`,
          score: 2,
          type: "text" as const,
          pointKind: "keypoint" as const,
          expected: `要点${n}`
        })),
        deductions: []
      }]
    });
    assertRubricIntegrity(historyRubric);

    const ev: AnswerEvidence = {
      lines: [
        { id: "L1", text: "1.生产力飞跃 2.城市化加速 3.阶级结构变化 4.世界市场形成 5.环境污染加剧", region: [10, 10, 500, 200], status: "active", confidence: 0.99 }
      ],
      finalAnswers: [],
      ambiguities: []
    };

    const result = calculateGrade({
      id: "history-any-k-cap",
      studentId: "S-HIST-01",
      fileName: "history.png",
      rubric: historyRubric,
      evidence: ev,
      finalAnswerJudgements: [{
        subquestionId: "17-1",
        status: "incorrect",
        evidenceLineIds: ["L1"],
        studentAnswer: "答出5点",
        referenceAnswer: "任答3点得6分",
        reason: "按采分要点封顶计分",
        confidence: 0.99
      }],
      decisions: [1, 2, 3, 4, 5].map((n) => ({
        subquestionId: "17-1",
        pointId: `KP${n}`,
        status: "satisfied" as const,
        evidenceLineIds: ["L1"],
        evidenceQuote: `要点${n}`,
        reason: `准确概括要点${n}`,
        confidence: 0.98,
        requiresReview: false
      })),
      modelName: "test-history-judge",
      durationMs: 18
    });

    expect(result.score).toBe(6);
    expect(result.subquestions[0]!.score).toBe(6);
    expect(result.subquestions[0]!.anyKCapApplied).toEqual({
      capCount: 3,
      awardedPointCount: 3,
      cappedPointIds: ["KP4", "KP5"]
    });
    expect(result.subquestions[0]!.decisions.filter((d) => d.scoringDisposition === "capped_by_any_k_rule").map((d) => d.pointId)).toEqual(["KP4", "KP5"]);
  });

  it("G3: deterministically verifies math intervals, sets, ordered tuples, and inequalities without weakening physics guardrails", () => {
    // 1. Physics single-value guardrail remains intact
    expect(parseSymbolicPhysicsExpression("1, 2", false)).toBeNull();
    expect(parseSymbolicPhysicsExpression("x > 2", false)).toBeNull();
    expect(parseSymbolicPhysicsExpression(String.raw`x \ge 2`, false)).toBeNull();

    // 2. Open vs closed interval endpoints MUST be strictly distinguished: (-1, 3] vs [-1, 3]
    const endpointMismatch = verifyMathExpressionAgainstRules("[-1, 3]", [{ expression: "(-1, 3]" }]);
    expect(endpointMismatch.status).toBe("contradictory");
    expect(endpointMismatch.reason).toContain("左端点开闭不一致");

    // 3. Equivalent interval / inequality representations
    expect(verifyMathExpressionAgainstRules(String.raw`\left(-1, \frac{6}{2}\right]`, [{ expression: "(-1, 3]" }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules(String.raw`-1 < x \le 3`, [{ expression: "(-1, 3]" }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules(String.raw`\{x \mid -1 < x \le 3\}`, [{ expression: "(-1, 3]" }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules(String.raw`x < -1 或 x \ge 2`, [{ expression: String.raw`(-\infty, -1) \cup [2, +\infty)` }]).status).toBe("equivalent");

    // 4. Unordered sets / multi-root answers
    expect(verifyMathExpressionAgainstRules("{-2, 1}", [{ expression: "{1, -2}" }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("x = -2 或 x = 1", [{ expression: String.raw`\{1, -2\}` }]).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("{1}", [{ expression: "{1, -2}" }]).status).toBe("contradictory");

    // 5. Ordered coordinate tuples (order-sensitive)
    expect(verifyMathExpressionAgainstRules(String.raw`(\frac{4}{2}, -3)`, [{ expression: "(2, -3)" }], { mathAnswerKind: "tuple" }).status).toBe("equivalent");
    expect(verifyMathExpressionAgainstRules("(-3, 2)", [{ expression: "(2, -3)" }], { mathAnswerKind: "tuple" }).status).toBe("contradictory");

    // 6. Integrated symbolicPrecheck routing for math subject
    const precheck = runSymbolicPrecheckForSubquestion({
      subject: "math",
      subquestion: {
        id: "M1",
        title: "定义域填空",
        maxScore: 5,
        finalAnswerPolicy: "full_credit",
        mathAnswerKind: "interval",
        finalAnswers: [{ expression: "(-1, 3]" }],
        scorePoints: [],
        deductions: []
      },
      effectiveExpression: "[-1, 3]",
      ambiguousCandidates: ["(-1, 3]"]
    });
    expect(precheck.effectiveMatchStatus).toBe("contradictory");
    expect(precheck.matchingCandidates).toEqual(["(-1, 3]"]);
    expect(precheck.nonMatchingCandidates).toEqual(["[-1, 3]"]);
  });

  it("G3: deterministically verifies chemistry atom/charge conservation and extended A-G / T-F choice domains", () => {
    // 1. Balanced combustion equation (order-insensitive reactants)
    const parsedBalanced = parseChemistryEquation(String.raw`\ce{2H2 + O2 -> 2H2O}`);
    expect(parsedBalanced?.atomsBalanced).toBe(true);
    expect(parsedBalanced?.chargeBalanced).toBe(true);
    expect(verifyChemistryEquation(String.raw`O_2 + 2H_2 = 2H_2O`, String.raw`\ce{2H2 + O2 -> 2H2O}`).status).toBe("equivalent");

    // 2. Unbalanced atoms rejected deterministically
    const unbalanced = verifyChemistryEquation(String.raw`\ce{H2 + O2 -> H2O}`, String.raw`\ce{2H2 + O2 -> 2H2O}`);
    expect(unbalanced.status).toBe("contradictory");
    expect(unbalanced.atomsBalanced).toBe(false);

    // 3. Ionic charge conservation check
    const badCharge = verifyChemistryEquation(String.raw`Fe^{3+} + Fe -> 2Fe^{2+}`, String.raw`2Fe^{3+} + Fe -> 3Fe^{2+}`);
    expect(badCharge.status).toBe("contradictory");
    expect(badCharge.chargeBalanced).toBe(false);
    expect(verifyChemistryEquation(String.raw`Fe + 2Fe^{3+} -> 3Fe^{2+}`, String.raw`2Fe^{3+} + Fe -> 3Fe^{2+}`).status).toBe("equivalent");

    // 4. Reversible vs irreversible arrow check
    const badArrow = verifyChemistryEquation(
      String.raw`\ce{CH3COOH -> CH3COO- + H+}`,
      String.raw`\ce{CH3COOH \rightleftharpoons CH3COO- + H+}`
    );
    expect(badArrow.status).toBe("contradictory");

    // 5. Case-sensitive chemical symbols: Co != CO
    expect(verifyChemistryAnswerAgainstRules("CO", [{ expression: "Co" }]).status).toBe("contradictory");

    // 6. Extended A-G (English 7-choose-5) & T/F boolean domains
    const eng75 = runSymbolicPrecheckForSubquestion({
      subject: "english",
      subquestion: {
        id: "E36",
        title: "七选五第36题",
        maxScore: 2.5,
        finalAnswerPolicy: "full_credit",
        choiceDomainPattern: "^[A-G]{1,7}$",
        finalAnswers: [{ expression: "G" }],
        scorePoints: [],
        deductions: []
      },
      effectiveExpression: "g",
      ambiguousCandidates: []
    });
    expect(eng75.effectiveMatchStatus).toBe("equivalent");

    const tfCheck = runSymbolicPrecheckForSubquestion({
      subject: "english",
      subquestion: {
        id: "TF1",
        title: "判断题",
        maxScore: 2,
        finalAnswerPolicy: "full_credit",
        choiceDomainPattern: "^(T|F)$",
        finalAnswers: [{ expression: "T" }],
        scorePoints: [],
        deductions: []
      },
      effectiveExpression: "True",
      ambiguousCandidates: []
    });
    expect(tfCheck.effectiveMatchStatus).toBe("equivalent");
  });

  it("G5: protects cross-subject LaTeX JSON escapes for chemistry and math round-trips", () => {
    // 1. Explicit unsafeLatexJsonEscapePattern coverage
    for (const cmd of [String.raw`\ce{H2O}`, String.raw`\rightleftharpoons`, String.raw`\to`, String.raw`\cup`, String.raw`\cap`, String.raw`\neq`, String.raw`\forall`]) {
      expect(unsafeLatexJsonEscapePattern.test(cmd)).toBe(true);
    }

    // 2. JSON round-trip zero corruption for chemistry & math LaTeX commands
    const rawModelJson = String.raw`{"chem":"\ce{2H2 + O2 -> 2H2O}","eq":"\ce{CH3COOH \rightleftharpoons CH3COO- + H+}","math":"\forall x \in (-1, 3] \cup [5, +\infty), x \cap A \neq \emptyset \to y"}`;
    expect(hasUnsafeLatexJsonEscape(rawModelJson)).toBe(true);
    const repaired = repairLatexJsonEscapes(rawModelJson);
    expect(repaired.repaired).toBe(true);
    const parsed = JSON.parse(repaired.json) as { chem: string; eq: string; math: string };
    expect(findDamagedLatexControlPath(parsed)).toBeNull();
    expect(parsed.chem).toBe(String.raw`\ce{2H2 + O2 -> 2H2O}`);
    expect(parsed.eq).toBe(String.raw`\ce{CH3COOH \rightleftharpoons CH3COO- + H+}`);
    expect(parsed.math).toBe(String.raw`\forall x \in (-1, 3] \cup [5, +\infty), x \cap A \neq \emptyset \to y`);
  });
});
