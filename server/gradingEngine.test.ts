import { describe, expect, it } from "vitest";
import type { AnswerEvidence, FinalAnswerJudgement, Rubric, RubricDecision } from "../shared/types.js";
import { demoRubric } from "./demoData.js";
import { calculateGrade, createFallbackTeacherCommentary, normalizeEvidenceReferences } from "./gradingEngine.js";
import { assertRubricIntegrity } from "./schemas.js";
import { clearCompletedLogs, getLogSnapshot } from "./systemLog.js";

const baseEvidence: AnswerEvidence = {
  lines: [
    { id: "L1", text: "mgR=1/2mv²", status: "active", confidence: 0.98 },
    { id: "L2", text: "N-mg=mv²/R", status: "active", confidence: 0.98 },
    { id: "L3", text: "N=2mg", status: "active", confidence: 0.98 }
  ],
  finalAnswers: [{ subquestionId: "Q1-1", lineId: "L3", expression: "N=2*m*g", unit: "N", confidence: 0.98 }],
  ambiguities: []
};

function finalJudgement(status: FinalAnswerJudgement["status"], studentAnswer = "N=2mg", confidence = 0.98): FinalAnswerJudgement {
  return {
    subquestionId: "Q1-1",
    status,
    evidenceLineIds: studentAnswer ? ["L3"] : [],
    studentAnswer,
    referenceAnswer: "N=3mg",
    reason: status === "correct" ? "教师确认答案正确" : status === "uncertain" ? "字迹无法确认" : "教师确认答案不正确",
    confidence
  };
}

function decisions(): RubricDecision[] {
  return [
    { subquestionId: "Q1-1", pointId: "P1", status: "satisfied", evidenceLineIds: ["L1"], evidenceQuote: "mgR=1/2mv²", reason: "公式正确", confidence: 0.98, requiresReview: false },
    { subquestionId: "Q1-1", pointId: "P2", status: "satisfied", evidenceLineIds: ["L2"], evidenceQuote: "N-mg=mv²/R", reason: "公式正确", confidence: 0.98, requiresReview: false },
    { subquestionId: "Q1-1", pointId: "P3", status: "not_satisfied", evidenceLineIds: ["L3"], evidenceQuote: "N=2mg", reason: "结果错误", confidence: 0.98, requiresReview: false }
  ];
}

function rubricWithUnitDeduction(): Rubric {
  const rubric = structuredClone(demoRubric);
  rubric.subquestions[0].deductions = [{
    id: "D1",
    reason: "最终结果单位错误",
    deduct: 1,
    exclusiveGroup: "result_format"
  }];
  return rubric;
}

describe("calculateGrade teacher-model authority", () => {
  it("awards an equivalent process formula solely from the model decision", () => {
    const rubric: Rubric = {
      title: "活塞平衡",
      recognizedQuestionText: "求状态Ⅱ压强",
      version: 1,
      status: "locked",
      questionType: "large",
      totalScore: 2,
      warnings: [],
      subquestions: [{
        id: "11-1",
        title: "状态Ⅱ压强",
        maxScore: 2,
        finalAnswerPolicy: "process_required",
        finalAnswers: [],
        scorePoints: [{
          id: "11-1-a",
          title: "列活塞平衡方程",
          description: "根据活塞平衡条件列式",
          score: 2,
          type: "formula",
          expected: "pS=p₀S+mg"
        }],
        deductions: []
      }]
    };
    const evidence: AnswerEvidence = {
      lines: [{ id: "L1", text: "p=p₀+mg/S", status: "active", confidence: 0.99 }],
      finalAnswers: [],
      ambiguities: []
    };
    const result = calculateGrade({
      id: "equivalent-model-authority",
      studentId: "S1",
      fileName: "answer.jpg",
      rubric,
      evidence,
      finalAnswerJudgements: [{
        subquestionId: "11-1",
        status: "incorrect",
        evidenceLineIds: ["L1"],
        studentAnswer: "p=p₀+mg/S",
        referenceAnswer: "p=1.2×10^5 Pa",
        reason: "最终数值未完成",
        confidence: 0.99
      }],
      decisions: [{
        subquestionId: "11-1",
        pointId: "11-1-a",
        status: "satisfied",
        evidenceLineIds: ["L1"],
        evidenceQuote: "p=p₀+mg/S",
        reason: "与 pS=p₀S+mg 物理和代数等价",
        confidence: 0.99,
        requiresReview: false
      }],
      modelName: "teacher-model",
      durationMs: 10
    });

    expect(result.score).toBe(2);
    expect(result.subquestions[0].decisions[0]).toMatchObject({
      status: "satisfied",
      awardedScore: 2,
      decisionSource: "model"
    });
  });

  it("records every rubric-point decision for audit without affecting the final web score", () => {
    clearCompletedLogs();
    const result = calculateGrade({
      id: "point-audit", studentId: "S1", fileName: "1.jpg", rubric: structuredClone(demoRubric), evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("incorrect")], decisions: decisions(), modelName: "test", durationMs: 10,
      operationId: "point-audit-operation"
    });
    const auditEntries = getLogSnapshot(100).entries.filter((entry) => (
      entry.operationId === "point-audit-operation" && entry.step === "score_point_audit"
    ));
    expect(auditEntries).toHaveLength(result.subquestions[0].decisions.length);
    expect(auditEntries.map((entry) => entry.details)).toEqual(expect.arrayContaining([
      expect.objectContaining({ pointId: "P1", awardedScore: 3, maxScore: 3, status: "satisfied" }),
      expect.objectContaining({ pointId: "P3", awardedScore: 0, maxScore: 2, status: "not_satisfied" })
    ]));
  });

  it("keeps full credit when the final answer is correct even if process points fail", () => {
    const rubric = structuredClone(demoRubric);
    rubric.subquestions[0].finalAnswerPolicy = "process_required";
    const evidence: AnswerEvidence = {
      ...baseEvidence,
      finalAnswers: [{ subquestionId: "Q1-1", lineId: "L3", expression: "N=3mg", unit: "N", confidence: 0.99 }]
    };
    const result = calculateGrade({
      id: "teacher-correct", studentId: "S1", fileName: "1.jpg", rubric, evidence,
      finalAnswerJudgements: [finalJudgement("correct", "N=3mg")],
      decisions: decisions(), modelName: "test", durationMs: 10
    });
    expect(result.score).toBe(8);
    expect(result.status).toBe("completed");
    expect(result.subquestions[0].decisions[2].status).toBe("not_satisfied");
    expect(result.subquestions[0].decisions.every((item) => item.scoringDisposition === "not_deducted_by_final_answer")).toBe(true);
    expect(result.subquestions[0].decisions.every((item) => item.awardedScore === item.maxScore)).toBe(true);
    expect(result.subquestions[0].finalAnswerDecisionSource).toBe("teacher_model");
  });

  it("uses the teacher decision without creating a local-equivalence conflict", () => {
    const rubric = rubricWithUnitDeduction();
    rubric.subquestions[0].finalAnswerPolicy = "process_required";
    rubric.subquestions[0].finalAnswers = [{ expression: "10", unit: "N" }];
    const evidence: AnswerEvidence = {
      ...baseEvidence,
      finalAnswers: [{ subquestionId: "Q1-1", lineId: "L3", expression: "10", confidence: 0.99 }]
    };
    const result = calculateGrade({
      id: "audit-conflict", studentId: "S", fileName: "s.jpg", rubric, evidence,
      finalAnswerJudgements: [finalJudgement("correct", "10")],
      decisions: decisions().map((item) => ({ ...item, status: "not_satisfied" as const })),
      appliedDeductions: [{ subquestionId: "Q1-1", ruleId: "D1", evidenceLineIds: ["L3"], reason: "单位缺失", confidence: 1 }],
      modelName: "test", durationMs: 10
    });
    expect(result.score).toBe(8);
    expect(result.status).toBe("completed");
    expect(result.subquestions[0].finalAnswerStatus).toBe("correct");
    expect(result.reviewReasons.join(" ")).not.toContain("本地等价审计");
    expect(result.subquestions[0].deductions).toHaveLength(0);
    expect(result.subquestions[0].auditDeductions).toHaveLength(1);
    expect(result.subquestions[0].auditDeductions?.[0].deductedScore).toBe(0);
    expect(result.subquestions[0].decisions.every((item) => item.status === "not_satisfied")).toBe(true);
    expect(result.subquestions[0].decisions.every((item) => item.awardedScore === item.maxScore)).toBe(true);
    expect(result.subquestions[0].decisions.every((item) => item.scoringDisposition === "not_deducted_by_final_answer")).toBe(true);
  });

  it("scores an unreadable process point as zero without creating a score range", () => {
    const result = calculateGrade({
      id: "uncertain-process", studentId: "S", fileName: "s.jpg", rubric: demoRubric,
      evidence: baseEvidence, finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions().map((item, index) => index === 2 ? { ...item, status: "insufficient_evidence" as const, requiresReview: true, reviewReason: "涂改无法确认" } : item),
      modelName: "test", durationMs: 10
    });
    expect(result.score).toBe(6);
    expect(result.maximumPossibleScore).toBe(6);
    expect(result.subquestions[0].uncertainScore).toBe(0);
    expect(result.subquestions[0].decisions[2].status).toBe("unreadable");
    expect(result.subquestions[0].decisions[2].scoringDisposition).toBe("not_awarded");
    expect(result.subquestions[0].decisions[2].awardedScore).toBe(0);
    expect(result.subquestions[0].decisions[2].uncertainScore).toBe(0);
    expect(result.status).toBe("needs_review");
    expect(result.reviewPolicy).toEqual({
      unreadableScoreThreshold: 2,
      unreadableAffectedScore: 2,
      unreadableReviewTriggered: true
    });
  });

  it("does not send unreadable points to human review below the configured score threshold", () => {
    const result = calculateGrade({
      id: "configured-threshold", studentId: "S", fileName: "s.jpg", rubric: demoRubric,
      evidence: baseEvidence, finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions().map((item, index) => index === 2 ? { ...item, status: "unreadable" as const, requiresReview: true, reviewReason: "涂改无法确认" } : item),
      unreadableReviewThreshold: 3,
      modelName: "test", durationMs: 10
    });

    expect(result.score).toBe(6);
    expect(result.subquestions[0].decisions[2].requiresReview).toBe(false);
    expect(result.reviewPolicy).toEqual({
      unreadableScoreThreshold: 3,
      unreadableAffectedScore: 2,
      unreadableReviewTriggered: false
    });
    expect(result.status).toBe("completed");
    expect(result.scoreResolved).toBe(true);
  });

  it("does not block score resolution for unreadable points from large-question point review below threshold", () => {
    const result = calculateGrade({
      id: "point-review-below-threshold", studentId: "S", fileName: "s.jpg", rubric: demoRubric,
      evidence: baseEvidence, finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions().map((item, index) => index === 2 ? {
        ...item,
        status: "unreadable" as const,
        requiresReview: true,
        reviewReason: "局部小分证据仍无法可靠辨认",
        decisionSource: "large_question_point_review"
      } : item),
      unreadableReviewThreshold: 20,
      modelName: "test", durationMs: 10
    });

    expect(result.score).toBe(6);
    expect(result.subquestions[0].decisions[2].requiresReview).toBe(false);
    expect(result.scoreResolved).toBe(true);
    expect(result.reviewPolicy).toEqual({
      unreadableScoreThreshold: 20,
      unreadableAffectedScore: 2,
      unreadableReviewTriggered: false
    });
    expect(result.status).toBe("completed");
  });

  it("does not review unreadable process work when a correct final answer removes all score impact", () => {
    const result = calculateGrade({
      id: "correct-answer-unreadable-process", studentId: "S", fileName: "s.jpg", rubric: demoRubric,
      evidence: baseEvidence, finalAnswerJudgements: [finalJudgement("correct", "N=3mg")],
      decisions: decisions().map((item) => ({ ...item, status: "unreadable" as const, requiresReview: true, reviewReason: "卷面无法辨认" })),
      unreadableReviewThreshold: 0.5,
      modelName: "test", durationMs: 10
    });

    expect(result.score).toBe(8);
    expect(result.reviewPolicy).toEqual({
      unreadableScoreThreshold: 0.5,
      unreadableAffectedScore: 0,
      unreadableReviewTriggered: false
    });
    expect(result.subquestions[0].decisions.every((item) => item.requiresReview === false)).toBe(true);
    expect(result.status).toBe("completed");
  });

  it("ignores a contradictory review flag on an otherwise clear scoring decision", () => {
    const result = calculateGrade({
      id: "clear-status-review-conflict", studentId: "S", fileName: "s.jpg", rubric: demoRubric,
      evidence: baseEvidence, finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions().map((item, index) => index === 2 ? {
        ...item,
        status: "satisfied" as const,
        requiresReview: true,
        reviewReason: "下标较潦草"
      } : item),
      modelName: "test", durationMs: 10
    });

    expect(result.subquestions[0].decisions[2]).toMatchObject({
      status: "satisfied",
      requiresReview: false,
      awardedScore: 2
    });
    expect(result.subquestions[0].decisions[2].reviewReason).toBeUndefined();
    expect(result.status).toBe("completed");
  });

  it("uses process points when the teacher model marks the final answer incorrect", () => {
    const result = calculateGrade({
      id: "teacher-incorrect", studentId: "S2", fileName: "2.jpg", rubric: demoRubric,
      evidence: baseEvidence, finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions(), modelName: "test", durationMs: 10
    });
    expect(result.score).toBe(6);
  });

  it("scores the built-in no-unit fixture as 3+3+0 without applying an undeclared deduction", () => {
    expect(demoRubric.subquestions[0].finalAnswers[0].unit).toBeUndefined();
    expect(demoRubric.subquestions[0].deductions).toEqual([]);
    const result = calculateGrade({
      id: "built-in-no-unit-fixture",
      studentId: "S",
      fileName: "fixture.jpg",
      rubric: demoRubric,
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions(),
      appliedDeductions: [{
        subquestionId: "Q1-1",
        ruleId: "D1",
        evidenceLineIds: ["L3"],
        reason: "最终结果未标注单位",
        confidence: 0.99
      }],
      modelName: "test",
      durationMs: 10
    });

    expect(result.subquestions[0].decisions.map((item) => `${item.awardedScore}/${item.maxScore}`)).toEqual(["3/3", "3/3", "0/2"]);
    expect(result.subquestions[0].score).toBe(6);
    expect(result.score).toBe(6);
    expect(result.subquestions[0].auditDeductions).toEqual([]);
  });

  it("does not apply two deductions from the same exclusive group", () => {
    const rubric = rubricWithUnitDeduction();
    rubric.subquestions[0].deductions.push({ id: "D2", reason: "符号格式错误", deduct: 2, exclusiveGroup: "result_format" });
    const result = calculateGrade({
      id: "deductions", studentId: "S3", fileName: "3.jpg", rubric, evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("incorrect")], decisions: decisions(), modelName: "test", durationMs: 10,
      appliedDeductions: [
        { subquestionId: "Q1-1", ruleId: "D1", evidenceLineIds: ["L3"], reason: "单位错误", confidence: 1 },
        { subquestionId: "Q1-1", ruleId: "D2", evidenceLineIds: ["L3"], reason: "符号错误", confidence: 1 }
      ]
    });
    expect(result.score).toBe(5);
    expect(result.subquestions[0].deductions).toHaveLength(1);
  });

  it("never reports or applies a deduction below zero", () => {
    const result = calculateGrade({
      id: "deduction-floor",
      studentId: "S",
      fileName: "zero.jpg",
      rubric: rubricWithUnitDeduction(),
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions().map((item) => ({
        ...item,
        status: "not_satisfied" as const
      })),
      appliedDeductions: [{
        subquestionId: "Q1-1",
        ruleId: "D1",
        evidenceLineIds: ["L3"],
        reason: "最终结果未标注单位",
        confidence: 0.99
      }],
      modelName: "test",
      durationMs: 10
    });

    expect(result.score).toBe(0);
    expect(result.subquestions[0].score).toBe(0);
    expect(result.subquestions[0].deductions).toHaveLength(0);
    expect(result.subquestions[0].auditDeductions?.[0]).toMatchObject({
      deductedScore: 0,
      scoringDisposition: "not_deducted_by_score_floor"
    });
  });

  it("marks a missing teacher judgement uncertain instead of falling back to local matching", () => {
    const result = calculateGrade({
      id: "missing-judgement", studentId: "S4", fileName: "4.jpg", rubric: demoRubric,
      evidence: baseEvidence, finalAnswerJudgements: [], decisions: decisions(), modelName: "test", durationMs: 10
    });
    expect(result.subquestions[0].finalAnswerStatus).toBe("uncertain");
    expect(result.subquestions[0].finalAnswerDecisionSource).toBe("missing_teacher_judgement");
    expect(result.status).toBe("needs_review");
  });

  it("treats an explicitly confirmed blank answer as resolved without process-point review", () => {
    const result = calculateGrade({
      id: "confirmed-blank-answer",
      studentId: "S5",
      fileName: "blank.jpg",
      rubric: structuredClone(demoRubric),
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      finalAnswerJudgements: [{
        subquestionId: "Q1-1",
        status: "missing",
        answerPresence: "no_effective_answer",
        evidenceLineIds: [],
        studentAnswer: "",
        referenceAnswer: "N=3mg",
        reason: "未发现有效作答",
        confidence: 0.99
      }],
      decisions: [],
      modelName: "test",
      durationMs: 10
    });

    expect(result.score).toBe(0);
    expect(result.scoreResolved).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.reviewReasons).toEqual([]);
    expect(result.subquestions[0].processAuditSummary?.reviewRequired).toBe(0);
    expect(result.subquestions[0].decisions.every((decision) => (
      decision.status === "not_present"
      && decision.requiresReview === false
      && decision.decisionSource === "synthetic_missing"
    ))).toBe(true);
  });
});

describe("real grading regression 16", () => {
  const rubric: Rubric = {
    title: "圆弧槽、滑块运动与弹性碰撞",
    recognizedQuestionText: "16",
    version: 1,
    status: "locked",
    questionType: "large",
    totalScore: 16,
    warnings: [],
    subquestions: [
      {
        id: "16(1)", title: "圆弧槽固定时的压力", maxScore: 4, finalAnswerPolicy: "process_required",
        finalAnswers: [{ expression: "$F=3mg$；方向竖直向下" }],
        scorePoints: [1, 2, 3, 4].map((index) => ({ id: `16(1)-${index}`, title: `P${index}`, description: "", score: 1, type: index === 4 ? "text" as const : "formula" as const, expected: "" })),
        deductions: []
      },
      {
        id: "16(2)", title: "圆弧槽不固定时A、C的速度", maxScore: 6, finalAnswerPolicy: "process_required",
        finalAnswers: [{ expression: String.raw`$v_{\text{A}}=\sqrt{\frac{gR}{3}}$；$v_{\text{C}}=2\sqrt{\frac{gR}{3}}$` }],
        scorePoints: [1, 2, 3].map((index) => ({ id: `16(2)-${index}`, title: `P${index}`, description: "", score: 2, type: index === 3 ? "result" as const : "formula" as const, expected: "" })),
        deductions: []
      },
      {
        id: "16(3)", title: "粗糙水平面的动摩擦因数", maxScore: 6, finalAnswerPolicy: "process_required",
        finalAnswers: [{ expression: String.raw`\mu=\frac{4}{9}` }],
        scorePoints: [1, 2, 3, 4, 5, 6].map((index) => ({ id: `16(3)-${index}`, title: `P${index}`, description: "", score: 1, type: index === 6 ? "result" as const : "formula" as const, expected: "" })),
        deductions: []
      }
    ]
  };

  const evidence: AnswerEvidence = {
    lines: [
      { id: "L07", text: "N'=N=3mg", status: "active", confidence: 0.97 },
      { id: "L08", text: "方向竖直向下", status: "active", confidence: 0.96 },
      { id: "L12", text: "mgR=1/2mV_C²+1/2·2mV_A²", status: "uncertain", confidence: 0.69 },
      { id: "L14", text: "V_A=sqrt(3gR)/3", status: "active", confidence: 0.9 },
      { id: "L15", text: "V_C=2sqrt(3gR)/3", status: "active", confidence: 0.94 },
      { id: "L16", text: "mV_C'=mV_C''+3mV_B", status: "active", confidence: 0.92 },
      { id: "L32", text: "mu=1/3", status: "active", confidence: 0.98 }
    ],
    finalAnswers: [
      { subquestionId: "16(1)", lineId: "L07", expression: "N'=N=3mg", confidence: 0.97 },
      { subquestionId: "16(1)", lineId: "L08", expression: "direction: vertically downward", confidence: 0.96 },
      { subquestionId: "16(2)", lineId: "L14", expression: "V_A=sqrt(3gR)/3", confidence: 0.9 },
      { subquestionId: "16(2)", lineId: "L15", expression: "V_C=2sqrt(3gR)/3", confidence: 0.94 },
      { subquestionId: "16(3)", lineId: "L32", expression: "mu=1/3", confidence: 0.98 }
    ],
    ambiguities: [{ lineId: "L12", reason: "机械能式第二项有涂改", scoreImpact: "possible" }]
  };

  const teacherJudgements: FinalAnswerJudgement[] = [
    { subquestionId: "16(1)", status: "correct", evidenceLineIds: ["L07", "L08"], studentAnswer: "N'=N=3mg；方向竖直向下", referenceAnswer: "F=3mg；方向竖直向下", reason: "压力大小和方向均与参考答案一致。", confidence: 0.99 },
    { subquestionId: "16(2)", status: "correct", evidenceLineIds: ["L14", "L15"], studentAnswer: "V_A=√(3gR)/3；V_C=2√(3gR)/3", referenceAnswer: "v_A=√(gR/3)；v_C=2√(gR/3)", reason: "两组速度分别与参考答案数学等价。", confidence: 0.98 },
    { subquestionId: "16(3)", status: "incorrect", evidenceLineIds: ["L32"], studentAnswer: "mu=1/3", referenceAnswer: "mu=4/9", reason: "最终数值与参考答案不同。", confidence: 0.99 }
  ];

  const processDecisions: RubricDecision[] = [
    ...[1, 2, 3, 4].map((index) => ({ subquestionId: "16(1)", pointId: `16(1)-${index}`, status: "satisfied" as const, evidenceLineIds: ["L07"], evidenceQuote: "N'=N=3mg", reason: "小问一过程审验通过", confidence: 0.98, requiresReview: false })),
    ...[1, 2, 3].map((index) => ({ subquestionId: "16(2)", pointId: `16(2)-${index}`, status: "satisfied" as const, evidenceLineIds: ["L14", "L15"], evidenceQuote: "V_A=sqrt(3gR)/3；V_C=2sqrt(3gR)/3", reason: "小问二过程审验通过", confidence: 0.98, requiresReview: false })),
    ...[1, 2, 3, 4, 5, 6].map((index) => ({
      subquestionId: "16(3)", pointId: `16(3)-${index}`,
      status: index === 1 ? "satisfied" as const : index === 2 ? "insufficient_evidence" as const : "not_satisfied" as const,
      evidenceLineIds: index === 1 ? ["L16"] : index === 6 ? ["L32"] : [],
      evidenceQuote: index === 1 ? "mV_C'=mV_C''+3mV_B" : index === 6 ? "mu=1/3" : "",
      reason: index === 1 ? "碰撞动量守恒公式正确" : "未满足该评分点",
      confidence: index === 2 ? 0.55 : 0.98,
      requiresReview: index === 2,
      reviewReason: index === 2 ? "碰撞能量关系需核对原卷" : undefined
    }))
  ];

  it("produces one deterministic score and never reserves points for ambiguity", () => {
    const result = calculateGrade({
      id: "real-16", studentId: "学生 01", fileName: "学生答案.png", rubric, evidence,
      finalAnswerJudgements: teacherJudgements, decisions: processDecisions, modelName: "teacher-model", durationMs: 10
    });
    expect(result.score).toBe(11);
    expect(result.maximumPossibleScore).toBe(11);
    expect(result.subquestions.map((item) => item.score)).toEqual([4, 6, 1]);
    expect(result.subquestions.map((item) => item.maximumPossibleScore)).toEqual([4, 6, 1]);
    expect(result.subquestions[0].decisions.every((item) => item.scoringDisposition === "not_deducted_by_final_answer")).toBe(true);
    expect(result.subquestions[1].decisions.every((item) => item.scoringDisposition === "not_deducted_by_final_answer")).toBe(true);
    expect(result.subquestions[2].finalAnswerStatus).toBe("incorrect");
    expect(result.subquestions[2].decisions[1].requiresReview).toBe(false);
    expect(result.reviewPolicy).toEqual({
      unreadableScoreThreshold: 2,
      unreadableAffectedScore: 1,
      unreadableReviewTriggered: false
    });
    expect(result.status).toBe("completed");
  });
});

describe("grading evidence and confidence safeguards", () => {
  it("keeps a low-confidence teacher judgement authoritative", () => {
    const result = calculateGrade({
      id: "low-confidence-correct", studentId: "S", fileName: "s.jpg", rubric: demoRubric,
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("correct", "N=3mg", 0.7)],
      decisions: decisions(), modelName: "test", durationMs: 10
    });

    expect(result.subquestions[0].finalAnswerStatus).toBe("correct");
    expect(result.subquestions[0].score).toBe(8);
    expect(result.status).toBe("completed");
  });

  it("does not override a teacher judgement with local evidence-reference rules", () => {
    const result = calculateGrade({
      id: "missing-evidence", studentId: "S", fileName: "s.jpg", rubric: demoRubric,
      evidence: baseEvidence,
      finalAnswerJudgements: [{
        ...finalJudgement("correct", "N=3mg"),
        evidenceLineIds: ["UNKNOWN"]
      }],
      decisions: decisions(), modelName: "test", durationMs: 10
    });

    expect(result.subquestions[0].finalAnswerStatus).toBe("correct");
    expect(result.subquestions[0].finalAnswerEvidenceLineIds).toEqual([]);
    expect(result.subquestions[0].score).toBe(8);
    expect(result.status).toBe("completed");
  });

  it("keeps a model process decision authoritative even when its evidence reference is invalid", () => {
    const result = calculateGrade({
      id: "invalid-point-evidence", studentId: "S", fileName: "s.jpg", rubric: demoRubric,
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions().map((decision) => decision.pointId === "P1"
        ? { ...decision, evidenceLineIds: ["UNKNOWN"] }
        : decision),
      modelName: "test", durationMs: 10
    });

    expect(result.subquestions[0].decisions[0].status).toBe("satisfied");
    expect(result.subquestions[0].decisions[0].awardedScore).toBe(3);
    expect(result.subquestions[0].uncertainScore).toBe(0);
    expect(result.subquestions[0].score).toBe(6);
    expect(result.subquestions[0].maximumPossibleScore).toBe(6);
    expect(result.status).toBe("completed");
  });

  it("requires an absence audit before accepting a not-present model judgement", () => {
    const result = calculateGrade({
      id: "low-confidence-not-present", studentId: "S", fileName: "s.jpg", rubric: demoRubric,
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions().map((decision) => decision.pointId === "P1"
        ? {
            ...decision,
            status: "not_present" as const,
            evidenceLineIds: [],
            evidenceQuote: "",
            reason: "没有找到对应公式",
            confidence: 0.7,
            requiresReview: false
          }
        : decision),
      modelName: "test", durationMs: 10
    });

    expect(result.subquestions[0].decisions[0].status).toBe("not_present");
    expect(result.subquestions[0].decisions[0].awardedScore).toBe(0);
    expect(result.subquestions[0].decisions[0].requiresReview).toBe(true);
    expect(result.subquestions[0].decisions[0].reviewReason).toContain("缺失审验");
    expect(result.subquestions[0].maximumPossibleScore).toBe(result.subquestions[0].score);
    expect(result.status).toBe("needs_review");
  });

  it("applies a model-selected deduction without a local evidence veto", () => {
    const result = calculateGrade({
      id: "deduction-without-evidence", studentId: "S", fileName: "s.jpg", rubric: rubricWithUnitDeduction(),
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions(),
      appliedDeductions: [{ subquestionId: "Q1-1", ruleId: "D1", evidenceLineIds: [], reason: "单位错误", confidence: 0.99 }],
      modelName: "test", durationMs: 10
    });

    expect(result.subquestions[0].deductions).toHaveLength(1);
    expect(result.subquestions[0].score).toBe(5);
    expect(result.status).toBe("completed");
  });

  it("reports missing process decisions instead of claiming full rule coverage", () => {
    const result = calculateGrade({
      id: "missing-process", studentId: "S", fileName: "s.jpg", rubric: demoRubric,
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: [], modelName: "test", durationMs: 10
    });

    expect(result.metrics.ruleCoverage).toBe(0);
    // Synthetic placeholders are excluded from process-metric denominators;
    // the missing decisions remain visible through needs_review/reviewReasons.
    expect(result.metrics.evidenceTraceability).toBe(1);
    expect(result.metrics.autoDecisionRate).toBe(1);
    expect(result.score).toBe(0);
    expect(result.maximumPossibleScore).toBe(0);
  });

  it("uses only executed process decisions for traceability and automatic-rate denominators", () => {
    const sourceDecisions = decisions();
    const result = calculateGrade({
      id: "mixed-process-metrics",
      studentId: "S",
      fileName: "metrics.jpg",
      rubric: demoRubric,
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: [
        { ...sourceDecisions[0], decisionSource: "final_answer_authority" as const },
        sourceDecisions[2]
      ],
      modelName: "test",
      durationMs: 10
    });

    // P1 is a final-answer-authority row and P2 is a synthetic missing row;
    // neither was an executed process audit. Only P3 belongs in these ratios.
    expect(result.metrics.ruleCoverage).toBeCloseTo(1 / 3);
    expect(result.metrics.evidenceTraceability).toBe(1);
    expect(result.metrics.autoDecisionRate).toBe(1);
    expect(result.status).toBe("needs_review");
  });

  it("returns a fixed zero when the final answer is missing and all six process points are unreadable", () => {
    const rubric: Rubric = {
      title: "动摩擦因数",
      recognizedQuestionText: "求动摩擦因数",
      version: 1,
      status: "locked",
      questionType: "large",
      totalScore: 6,
      warnings: [],
      subquestions: [{
        id: "16(3)",
        title: "求动摩擦因数",
        maxScore: 6,
        finalAnswerPolicy: "process_required",
        finalAnswers: [{ expression: String.raw`\mu=\frac{4}{9}` }],
        scorePoints: [1, 2, 3, 4, 5, 6].map((index) => ({
          id: `16(3)-${index}`,
          title: `评分点${index}`,
          description: "",
          score: 1,
          type: index === 6 ? "result" as const : "formula" as const,
          expected: ""
        })),
        deductions: []
      }]
    };
    const evidence: AnswerEvidence = {
      lines: [
        { id: "L1", text: "整行已划去", status: "crossed_out", confidence: 0.99 },
        { id: "L2", text: "含混关系式", status: "uncertain", confidence: 0.55 }
      ],
      finalAnswers: [],
      ambiguities: [{ lineId: "L2", reason: "大面积涂改，公式无法辨认", scoreImpact: "certain" }]
    };
    const result = calculateGrade({
      id: "missing-final-six-unreadable",
      studentId: "S",
      fileName: "answer.jpg",
      rubric,
      evidence,
      finalAnswerJudgements: [{
        subquestionId: "16(3)",
        status: "missing",
        evidenceLineIds: [],
        studentAnswer: "未写出可识别的动摩擦因数最终值",
        referenceAnswer: "mu=4/9",
        reason: "有效卷面中没有明确最终答案，先前数值已划去。",
        confidence: 0.98
      }],
      decisions: rubric.subquestions[0].scorePoints.map((point) => ({
        subquestionId: "16(3)",
        pointId: point.id,
        status: "unreadable" as const,
        evidenceLineIds: ["L2"],
        evidenceQuote: "含混关系式",
        reason: "存在作答痕迹，但无法确认写出了该评分点。",
        confidence: 0.95,
        requiresReview: true,
        reviewReason: "卷面无法辨认"
      })),
      modelName: "teacher-model",
      durationMs: 10
    });

    expect(result.score).toBe(0);
    expect(result.maximumPossibleScore).toBe(0);
    expect(result.subquestions[0].score).toBe(0);
    expect(result.subquestions[0].maximumPossibleScore).toBe(0);
    expect(result.subquestions[0].uncertainScore).toBe(0);
    expect(result.subquestions[0].finalAnswerStatus).toBe("missing");
    expect(result.subquestions[0].decisions.every((decision) => decision.awardedScore === 0)).toBe(true);
    expect(result.subquestions[0].processAuditSummary).toMatchObject({ unreadable: 6, reviewRequired: 6 });
    expect(result.status).toBe("needs_review");
    expect(result.scoreResolved).toBe(false);
  });

  it("treats absent or crossed-out work as not present without reserving points", () => {
    const crossedOutEvidence: AnswerEvidence = {
      lines: [{ id: "L4", text: "N=3mg", region: [10, 10, 40, 20], status: "crossed_out", confidence: 0.99 }],
      finalAnswers: [],
      ambiguities: []
    };
    const result = calculateGrade({
      id: "crossed-out-only",
      studentId: "S",
      fileName: "answer.jpg",
      rubric: demoRubric,
      evidence: crossedOutEvidence,
      finalAnswerJudgements: [{
        subquestionId: "Q1-1",
        status: "missing",
        evidenceLineIds: [],
        studentAnswer: "",
        referenceAnswer: "N=3mg",
        reason: "只有已划掉的结果，没有有效最终答案。",
        confidence: 0.99
      }],
      decisions: demoRubric.subquestions[0].scorePoints.map((point) => ({
        subquestionId: "Q1-1",
        pointId: point.id,
        status: "not_present" as const,
        evidenceLineIds: ["L4"],
        evidenceQuote: "已划掉：N=3mg",
        reason: "有效卷面中未保留该评分点。",
        confidence: 0.99,
        requiresReview: false
      })),
      modelName: "teacher-model",
      durationMs: 10
    });

    expect(result.score).toBe(0);
    expect(result.maximumPossibleScore).toBe(0);
    expect(result.status).toBe("completed");
    expect(result.scoreResolved).toBe(true);
    expect(result.subquestions[0].processAuditSummary).toMatchObject({ notPresent: 3, reviewRequired: 0 });
    expect(result.metrics.evidenceTraceability).toBe(1);
    expect(result.metrics.autoDecisionRate).toBe(1);
  });

  it("removes duplicate and crossed-out final answer references", () => {
    const normalized = normalizeEvidenceReferences({
      lines: [
        { id: "L1", text: "x=1", status: "active", confidence: 0.9 },
        { id: "L1", text: "duplicate", status: "active", confidence: 0.9 },
        { id: "L2", text: "x=2", status: "crossed_out", confidence: 0.9 }
      ],
      finalAnswers: [
        { subquestionId: "Q1-1", lineId: "L1", expression: "x=1", confidence: 0.9 },
        { subquestionId: "Q1-1", lineId: "L2", expression: "x=2", confidence: 0.9 },
        { subquestionId: "Q1-1", lineId: "UNKNOWN", expression: "x=3", confidence: 0.9 }
      ],
      ambiguities: []
    });

    expect(normalized.lines.map((line) => line.id)).toEqual(["L1", "L2"]);
    expect(normalized.finalAnswers.map((answer) => answer.lineId)).toEqual(["L1"]);
    expect(normalized.ambiguities).toHaveLength(3);
  });

  it("rejects duplicate IDs and inconsistent totals before locking", () => {
    const invalid = structuredClone(demoRubric);
    invalid.totalScore = 9;
    invalid.subquestions[0].scorePoints[1].id = invalid.subquestions[0].scorePoints[0].id;
    expect(() => assertRubricIntegrity(invalid)).toThrow("评分标准校验失败");
  });

  it("counts large_question_point_review decisions with locatable evidence toward autoDecisionRate", () => {
    const regionEvidence: AnswerEvidence = {
      lines: [
        { id: "L1", text: "mgR=1/2mv²", region: [10, 10, 120, 30], status: "active", confidence: 0.98 },
        { id: "L2", text: "N-mg=mv²/R", region: [10, 50, 120, 30], status: "active", confidence: 0.98 },
        { id: "L3", text: "N=2mg", region: [10, 90, 120, 30], status: "active", confidence: 0.98 }
      ],
      finalAnswers: [{ subquestionId: "Q1-1", lineId: "L3", expression: "N=2mg", confidence: 0.98 }],
      ambiguities: []
    };
    const result = calculateGrade({
      id: "large-point-review-auto-rate",
      studentId: "S",
      fileName: "answer.jpg",
      rubric: demoRubric,
      evidence: regionEvidence,
      evidenceValidationMode: "direct_visual",
      finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions().map((d) => ({ ...d, decisionSource: "large_question_point_review" as const })),
      modelName: "teacher-model",
      durationMs: 12
    });

    expect(result.metrics.evidenceTraceability).toBe(1);
    expect(result.metrics.autoDecisionRate).toBe(1);
  });

  it("generates natural physics-teacher fallback commentary without internal audit jargon", () => {
    const fullResult = calculateGrade({
      id: "full-commentary",
      studentId: "S1",
      fileName: "1.jpg",
      rubric: demoRubric,
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("correct", "N=3mg")],
      decisions: decisions(),
      modelName: "test",
      durationMs: 10
    });
    const fullCommentary = createFallbackTeacherCommentary(fullResult);
    expect(fullCommentary.overallComment).toContain("得满分（8/8 分）");
    expect(fullCommentary.overallComment).not.toContain("过程审验已执行");

    const partialResult = calculateGrade({
      id: "partial-commentary",
      studentId: "S2",
      fileName: "2.jpg",
      rubric: demoRubric,
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("incorrect")],
      decisions: decisions(),
      modelName: "test",
      durationMs: 10
    });
    const partialCommentary = createFallbackTeacherCommentary(partialResult);
    expect(partialCommentary.overallComment).toContain("6/8 分");
    expect(partialCommentary.overallComment).toContain("结果错误");

    const reviewResult = calculateGrade({
      id: "review-commentary",
      studentId: "S3",
      fileName: "3.jpg",
      rubric: demoRubric,
      evidence: baseEvidence,
      finalAnswerJudgements: [finalJudgement("uncertain")],
      decisions: decisions(),
      modelName: "test",
      durationMs: 10
    });
    const reviewCommentary = createFallbackTeacherCommentary(reviewResult);
    expect(reviewCommentary.overallComment).toContain("建议人工核对原卷");
    expect(reviewCommentary.overallComment).not.toContain("待复核项目当前不计分");
    expect(reviewCommentary.overallComment).not.toContain("不形成分数区间");
  });

  it("enforces status-based awardedScore invariants, confirmedNoEffectiveAnswer zeroing, and eliminates float drift", () => {
    const floatRubric: Rubric = {
      title: "浮点与状态权威测试",
      recognizedQuestionText: "测试",
      version: 1,
      status: "locked",
      questionType: "large",
      totalScore: 0.3,
      warnings: [],
      subquestions: [{
        id: "Q1",
        title: "(1)",
        maxScore: 0.3,
        finalAnswerPolicy: "full_credit",
        finalAnswers: [{ expression: "1" }],
        scorePoints: [
          { id: "P1", title: "点1", description: "", score: 0.1, type: "formula", expected: "a" },
          { id: "P2", title: "点2", description: "", score: 0.2, type: "result", expected: "b" }
        ],
        deductions: [
          { id: "D_NEG", reason: "非法负扣分", deduct: -1, exclusiveGroup: "g1" },
          { id: "D_DEC", reason: "小数扣分", deduct: 0.1, exclusiveGroup: "g2" }
        ]
      }]
    };
    const ev: AnswerEvidence = {
      lines: [{ id: "L1", text: "a", region: [0, 0, 10, 10], status: "active", confidence: 0.99 }],
      finalAnswers: [],
      ambiguities: []
    };

    // 1. not_present / unreadable 即使携带非零 awardedScore 也必须强制计 0
    const statusGuarded = calculateGrade({
      id: "status-guard",
      studentId: "S1",
      fileName: "1.png",
      rubric: floatRubric,
      evidence: ev,
      finalAnswerJudgements: [{
        subquestionId: "Q1",
        status: "incorrect",
        evidenceLineIds: ["L1"],
        studentAnswer: "0",
        referenceAnswer: "1",
        reason: "错误",
        confidence: 0.99
      }],
      decisions: [
        { subquestionId: "Q1", pointId: "P1", status: "not_present", awardedScore: 0.1, evidenceLineIds: ["L1"], evidenceQuote: "", reason: "未写", confidence: 0.9, requiresReview: false },
        { subquestionId: "Q1", pointId: "P2", status: "unreadable", awardedScore: 0.2, evidenceLineIds: ["L1"], evidenceQuote: "", reason: "模糊", confidence: 0.4, requiresReview: true }
      ],
      modelName: "test",
      durationMs: 10
    });
    expect(statusGuarded.score).toBe(0);
    expect(statusGuarded.subquestions[0].decisions.map((d) => d.awardedScore)).toEqual([0, 0]);
    expect(statusGuarded.subquestions[0].decisions.every((d) => d.scoringDisposition === "not_awarded")).toBe(true);

    // 2. 浮点精度消除 (0.1 + 0.2 = 0.3, 扣 0.1 = 0.2)，负扣分钳位为 0
    const floatPrecision = calculateGrade({
      id: "float-precision",
      studentId: "S2",
      fileName: "2.png",
      rubric: floatRubric,
      evidence: ev,
      finalAnswerJudgements: [{
        subquestionId: "Q1",
        status: "incorrect",
        evidenceLineIds: ["L1"],
        studentAnswer: "0",
        referenceAnswer: "1",
        reason: "错误",
        confidence: 0.99
      }],
      decisions: [
        { subquestionId: "Q1", pointId: "P1", status: "satisfied", evidenceLineIds: ["L1"], evidenceQuote: "a", reason: "对", confidence: 0.99, requiresReview: false },
        { subquestionId: "Q1", pointId: "P2", status: "satisfied", evidenceLineIds: ["L1"], evidenceQuote: "b", reason: "对", confidence: 0.99, requiresReview: false }
      ],
      appliedDeductions: [
        { subquestionId: "Q1", ruleId: "D_NEG", evidenceLineIds: ["L1"], reason: "负扣分测试", confidence: 1 },
        { subquestionId: "Q1", ruleId: "D_DEC", evidenceLineIds: ["L1"], reason: "正常扣0.1", confidence: 1 }
      ],
      modelName: "test",
      durationMs: 10
    });
    expect(floatPrecision.score).toBe(0.2);
    expect(floatPrecision.subquestions[0].score).toBe(0.2);
    expect(floatPrecision.subquestions[0].deductions).toHaveLength(1);
    expect(floatPrecision.subquestions[0].deductions[0].deductedScore).toBe(0.1);

    // 3. confirmedNoEffectiveAnswer 时强制计 0 且排除 isUnauditedNotPresent
    const confirmedBlank = calculateGrade({
      id: "confirmed-blank-model-decision",
      studentId: "S3",
      fileName: "3.png",
      rubric: floatRubric,
      evidence: { lines: [], finalAnswers: [], ambiguities: [] },
      finalAnswerJudgements: [{
        subquestionId: "Q1",
        status: "missing",
        answerPresence: "no_effective_answer",
        evidenceLineIds: [],
        studentAnswer: "",
        referenceAnswer: "1",
        reason: "白卷",
        confidence: 0.99
      }],
      decisions: [
        { subquestionId: "Q1", pointId: "P1", status: "not_present", awardedScore: 0.1, evidenceLineIds: [], evidenceQuote: "", reason: "未作答", confidence: 0.99, requiresReview: false, decisionSource: "model" },
        { subquestionId: "Q1", pointId: "P2", status: "satisfied", evidenceLineIds: [], evidenceQuote: "", reason: "误判", confidence: 0.99, requiresReview: false, decisionSource: "model" }
      ],
      modelName: "test",
      durationMs: 10
    });
    expect(confirmedBlank.score).toBe(0);
    expect(confirmedBlank.status).toBe("completed");
    expect(confirmedBlank.reviewReasons).toEqual([]);
  });
});
