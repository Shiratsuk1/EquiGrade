import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionRubric } from "../../../shared/types.js";
import BIOLOGY_SUBJECT_PACK, { BIOLOGY_SUBJECT_PACK as NAMED_BIO_PACK } from "../../../shared/subjectPacks/packs/biology.js";
import biologyVerifierPlugin, {
  auditBiologyCausalChain,
  auditBiologyExperimentDesign,
  auditGeneticDiagramElements,
  checkBiologyTypoVeto,
  parseBiologyGenotype,
  verifyBiologyAnswerAgainstRules
} from "./biologyVerifier.js";

function makeBioSubquestion(overrides: Partial<SubquestionRubric> = {}): SubquestionRubric {
  return {
    id: "sq-1",
    title: "(1)",
    maxScore: 4,
    finalAnswerPolicy: "process_required",
    finalAnswers: [{ expression: "AaX^B X^b" }],
    scorePoints: [
      { id: "P1", title: "基因型", description: "", score: 4, type: "result", expected: "AaX^B X^b" }
    ],
    deductions: [],
    ...overrides
  };
}

describe("Biology Pika Subject Pack & Verifier", () => {
  it("exports valid pika_v1 biology subject pack metadata", () => {
    expect(BIOLOGY_SUBJECT_PACK).toBe(NAMED_BIO_PACK);
    expect(BIOLOGY_SUBJECT_PACK.packVersion).toBe("pika_v1");
    expect(BIOLOGY_SUBJECT_PACK.id).toBe("biology");
    expect(BIOLOGY_SUBJECT_PACK.defaultFinalAnswerPolicy).toBe("process_required");
    expect(BIOLOGY_SUBJECT_PACK.verifierPolicy.caseSensitiveLiteral).toBe(true);
    expect(BIOLOGY_SUBJECT_PACK.rendererPolicy.autoDetectInlineFormula).toBe(false);
  });

  it("enforces high-frequency biology typo veto dictionary without false positives", () => {
    expect(checkBiologyTypoVeto("菲林试剂", "斐林试剂").vetoed).toBe(true);
    expect(checkBiologyTypoVeto("双缩尿试剂", "双缩脲试剂").vetoed).toBe(true);
    expect(checkBiologyTypoVeto("拟和", "拟核").vetoed).toBe(true);
    expect(checkBiologyTypoVeto("神经递汁", "神经递质").vetoed).toBe(true);
    expect(checkBiologyTypoVeto("类装体薄膜", "类囊体薄膜").vetoed).toBe(true);
    expect(checkBiologyTypoVeto("胚芽梢", "胚芽鞘").vetoed).toBe(true);
    expect(checkBiologyTypoVeto("质闭分离", "质壁分离").vetoed).toBe(true);
    expect(checkBiologyTypoVeto("反射孤", "反射弧").vetoed).toBe(true);
    expect(checkBiologyTypoVeto("纯和子", "纯合子").vetoed).toBe(true);
    expect(checkBiologyTypoVeto("琼酯", "琼脂").vetoed).toBe(true);

    // Correct terms pass cleanly
    expect(checkBiologyTypoVeto("斐林试剂", "斐林试剂").vetoed).toBe(false);
    expect(verifyBiologyAnswerAgainstRules("斐林试剂", [{ expression: "斐林试剂" }]).status).toBe("equivalent");
    expect(verifyBiologyAnswerAgainstRules("菲林试剂", [{ expression: "斐林试剂" }]).status).toBe("contradictory");
  });

  it("verifies case-sensitive genotypes, sex-linked alleles, ABO alleles, linked chromosomes, crosses, and ratios", () => {
    // Equivalent allele orderings within same locus / unlinked loci
    expect(verifyBiologyAnswerAgainstRules("aAX^b X^B", [{ expression: "AaX^B X^b" }]).status).toBe("equivalent");
    expect(verifyBiologyAnswerAgainstRules("AaX^{B}X^{b}", [{ expression: "AaX^B X^b" }]).status).toBe("equivalent");
    expect(verifyBiologyAnswerAgainstRules("AaXᴮXᵇ", [{ expression: "AaX^B X^b" }]).status).toBe("equivalent");
    expect(verifyBiologyAnswerAgainstRules("I^B I^A", [{ expression: "I^A I^B" }]).status).toBe("equivalent");
    expect(verifyBiologyAnswerAgainstRules("AA 或 Aa", [{ expression: "Aa、AA" }]).status).toBe("equivalent");

    // Case-sensitive errors MUST be caught as contradictory
    const wrongAllele = verifyBiologyAnswerAgainstRules("AaX^b X^b", [{ expression: "AaX^B X^b" }]);
    expect(wrongAllele.status).toBe("contradictory");
    expect(wrongAllele.reason).toContain("大小写");

    expect(verifyBiologyAnswerAgainstRules("AAX^B X^b", [{ expression: "AaX^B X^b" }]).status).toBe("contradictory");
    expect(verifyBiologyAnswerAgainstRules("x^B y", [{ expression: "X^B Y" }]).status).toBe("contradictory");

    // Linked chromosome notation distinguishes cis `AB/ab` vs trans `Ab/aB`
    expect(parseBiologyGenotype("ab/AB")?.canonicalKey).toBe(parseBiologyGenotype("AB/ab")?.canonicalKey);
    expect(verifyBiologyAnswerAgainstRules("Ab/aB", [{ expression: "AB/ab" }]).status).toBe("contradictory");

    // Genetic crosses & ratios
    expect(verifyBiologyAnswerAgainstRules("aabb × AaBb", [{ expression: "AaBb × aabb" }]).status).toBe("equivalent");
    expect(verifyBiologyAnswerAgainstRules("AaX^b Y(♂) × aaX^B X^b(♀)", [{ expression: "aaX^B X^b(♀) × AaX^b Y(♂)" }]).status).toBe("equivalent");
    expect(verifyBiologyAnswerAgainstRules("AaX^b Y(♀) × aaX^B X^b(♂)", [{ expression: "aaX^B X^b(♀) × AaX^b Y(♂)" }]).status).toBe("contradictory");
    expect(verifyBiologyAnswerAgainstRules("9：3：3：1", [{ expression: "9:3:3:1" }]).status).toBe("equivalent");
    expect(verifyBiologyAnswerAgainstRules("3:1", [{ expression: "9:3:3:1" }]).status).toBe("contradictory");
    // Multi-choice option sets (`BC`, `BD`, `ACD`) defer cleanly to choice verifier
    expect(verifyBiologyAnswerAgainstRules("CB", [{ expression: "BC" }]).status).toBe("no_match");
    expect(verifyBiologyAnswerAgainstRules("DB", [{ expression: "BD" }]).status).toBe("no_match");
  });

  it("audits long-sentence mechanism causal chains for skipped intermediate steps and direction inversions", () => {
    const nodes = [
      { label: "血糖升高刺激", keywords: ["血糖升高", "高血糖"] },
      { label: "胰岛B细胞分泌胰岛素增加", keywords: ["胰岛B细胞", "胰岛素"] },
      { label: "促进组织细胞摄取利用储存葡萄糖", keywords: ["摄取", "利用", "储存"] },
      { label: "血糖浓度降低", keywords: ["血糖降低", "降低血糖"] }
    ];

    // Shortcut answer jumping from stimulus to result without intermediate pathway
    const shortcut = auditBiologyCausalChain({
      studentText: "血糖升高后直接使血糖降低",
      orderedCausalNodes: nodes
    });
    expect(shortcut.causalBreaks.length).toBeGreaterThanOrEqual(2);
    expect(shortcut.coverageRatio).toBe(0.5);

    // Direction inversion check
    const inverted = auditBiologyCausalChain({
      studentText: "刺激导致神经细胞Na+外流，抑制兴奋产生",
      orderedCausalNodes: [
        { label: "Na+内流形成动作电位", keywords: ["Na+内流", "钠离子内流"] },
        { label: "产生兴奋", keywords: ["产生兴奋", "兴奋"] }
      ]
    });
    expect(inverted.directionInversions.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces experimental design 5 principles and triggers control-group hard gate", () => {
    // Missing control group triggers hard gate cap <= 50%
    const noControl = auditBiologyExperimentDesign(
      "取生理状况相同的小鼠若干只，注射一定浓度药物X，在相同且适宜条件下培养一段时间后测定血糖含量，若血糖降低则说明药物有效。"
    );
    expect(noControl.controlGroupMissingHardGate).toBe(true);
    expect(noControl.recommendedScoreCapRatio).toBe(0.5);
    expect(noControl.missingPrinciples).toContain("对照组设置（硬门槛）");

    // Full 5-principle experimental design passes without hard gate
    const fullDesign = auditBiologyExperimentDesign(
      "将生理状况相同的小鼠随机均分为甲、乙两组并编号；甲组（实验组）注射适量药物X溶液，乙组（对照组）注射等量生理盐水；在相同且适宜条件下培养一段时间后测定两组血糖含量，若甲组血糖显著低于乙组则说明药物X具有降血糖作用。"
    );
    expect(fullDesign.controlGroupMissingHardGate).toBe(false);
    expect(fullDesign.satisfiedCount).toBe(5);
    expect(fullDesign.missingPrinciples).toEqual([]);

    // Mutual-control multi-temperature gradient (0℃/37℃/100℃) without writing "空白对照"/"对照组"
    const tempMutual = auditBiologyExperimentDesign(
      "取等量淀粉酶和淀粉溶液，平均分成甲、乙、丙三组并编号，分别置于0℃、37℃、100℃水浴中保温相同时间后混合，滴加碘液观察颜色变化。"
    );
    expect(tempMutual.principles.controlGroupPresent).toBe(true);
    expect(tempMutual.controlGroupMissingHardGate).toBe(false);
    expect(tempMutual.satisfiedCount).toBe(5);

    // Mutual-control pH gradient without explicit "对照组" wording
    const phMutual = auditBiologyExperimentDesign(
      "将等量过氧化氢酶溶液均分为三组，分别在 pH 为 3、7、11 条件下加入等量过氧化氢溶液，测定单位时间氧气产生量。"
    );
    expect(phMutual.principles.controlGroupPresent).toBe(true);
    expect(phMutual.controlGroupMissingHardGate).toBe(false);

    // Anti-gaming negative cases: single-temperature or duplicate-level groups or ungrouped statements still trigger hard gate
    const singleTemp = auditBiologyExperimentDesign(
      "取生理状况相同的小鼠若干只，在37℃条件下注射药物X，培养2小时后测定血糖含量。"
    );
    expect(singleTemp.controlGroupMissingHardGate).toBe(true);

    const sameLevelGroups = auditBiologyExperimentDesign(
      "将淀粉酶平均分成甲、乙两组，甲组在37℃保温，乙组也在37℃保温，测定淀粉剩余量。"
    );
    expect(sameLevelGroups.controlGroupMissingHardGate).toBe(true);

    const ungroupedConclusion = auditBiologyExperimentDesign(
      "淀粉酶在37℃活性最高，0℃活性受抑制，100℃变性失活，直接测定颜色变化。"
    );
    expect(ungroupedConclusion.controlGroupMissingHardGate).toBe(true);
  });

  it("audits genetic diagram mandatory checklist elements", () => {
    const complete = auditGeneticDiagramElements(
      "P 亲代 高茎(Dd) × 矮茎(dd) ↓ 配子 D、d 与 d ↓ F1 子代 基因型 Dd、dd 表现型 高茎、矮茎 比例 1:1"
    );
    expect(complete.missingElements).toEqual([]);
    expect(complete.completenessRatio).toBe(1);

    const incomplete = auditGeneticDiagramElements("P Dd × dd → F1 Dd、dd");
    expect(incomplete.missingElements.some((m) => m.includes("配子"))).toBe(true);
    expect(incomplete.missingElements.some((m) => m.includes("表现型"))).toBe(true);
    expect(incomplete.missingElements.some((m) => m.includes("比例"))).toBe(true);
  });

  it("integrates via biologyVerifierPlugin for atomic veto, experiment hard gate, and genetic diagram audit", () => {
    const sqGenotype = makeBioSubquestion({ finalAnswers: [{ expression: "AaX^B X^b" }] });
    const atomicRes = biologyVerifierPlugin.verifyAtomicAnswer?.({
      subject: "biology",
      gradingParadigm: "atomic_blank",
      studentExpr: "AaX^b X^b",
      ambiguousCandidates: ["AaX^B X^b", "AaX^b X^b"],
      rules: sqGenotype.finalAnswers,
      subquestion: sqGenotype
    });
    expect(atomicRes?.summary.effectiveMatchStatus).toBe("contradictory");
    expect(atomicRes?.extraConflictTriggers).toContain("score_sensitive_ambiguity");

    // Experiment design missing control group -> cap_score at 50% of maxScore
    const expSq = makeBioSubquestion({
      id: "sq-exp",
      title: "(3) 实验思路设计",
      maxScore: 6,
      scorePoints: [
        { id: "P1", title: "分组与处理", description: "设计对照实验验证激素作用", score: 3, type: "text", pointKind: "keypoint", expected: "分组并设对照组" },
        { id: "P2", title: "观测与预期结论", description: "记录指标并写出预期结果结论", score: 3, type: "text", pointKind: "keypoint", expected: "观察指标并对应结论" }
      ]
    });
    const expRubric: Rubric = {
      title: "激素调节实验设计",
      recognizedQuestionText: "请写出验证药物X降血糖作用的实验设计思路",
      version: 1,
      status: "saved",
      questionType: "large",
      subject: "biology",
      gradingParadigm: "point_matching",
      totalScore: 6,
      subquestions: [expSq],
      warnings: []
    };
    const expAudit = biologyVerifierPlugin.auditSubjectiveResponse?.({
      subject: "biology",
      gradingParadigm: "point_matching",
      subquestion: expSq,
      rubric: expRubric,
      studentTranscription: "取生理状况相同的小鼠注射药物X，培养后测定血糖变化。",
      questionText: expRubric.recognizedQuestionText,
      pointDecisions: []
    });
    const capFinding = expAudit?.findings.find((f) => f.severity === "cap_score");
    expect(capFinding).toBeDefined();
    expect(capFinding?.capMaxScore).toBe(3);
    expect(capFinding?.requiresHumanReview).toBe(true);

    // Multi-temperature mutual-control experiment (0℃/37℃/100℃) must NOT be capped from 4/6 down to 3/6
    const mutualTempAudit = biologyVerifierPlugin.auditSubjectiveResponse?.({
      subject: "biology",
      gradingParadigm: "point_matching",
      subquestion: expSq,
      rubric: {
        ...expRubric,
        title: "探究温度对淀粉酶活性的影响实验设计",
        recognizedQuestionText: "请写出探究温度对淀粉酶活性影响的实验设计思路（6分）"
      },
      studentTranscription:
        "取等量淀粉酶与淀粉溶液，平均分成三组并编号，分别置于0℃、37℃、100℃水浴中保温相同时间后混合，滴加碘液观察颜色变化。",
      questionText: "请写出探究温度对淀粉酶活性影响的实验设计思路（6分）",
      pointDecisions: []
    });
    expect(mutualTempAudit?.findings.filter((f) => f.severity === "cap_score") ?? []).toEqual([]);
  });
});
