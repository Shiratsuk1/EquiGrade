import { describe, expect, it } from "vitest";
import type { Rubric, SubquestionRubric } from "../../../shared/types.js";
import CHEMISTRY_SUBJECT_PACK, { CHEMISTRY_SUBJECT_PACK as NAMED_CHEM_PACK } from "../../../shared/subjectPacks/packs/chemistry.js";
import chemistryVerifierPlugin, {
  auditOrganicStructureFormula,
  checkChemistryTypoVeto,
  detectElementCaseError,
  parseChemistryEquation,
  verifyChemistryAnswerAgainstRules,
  verifyChemistryEquation
} from "./chemistryVerifier.js";

function makeChemSubquestion(overrides: Partial<SubquestionRubric> = {}): SubquestionRubric {
  return {
    id: "sq-1",
    title: "(1)",
    maxScore: 2,
    finalAnswerPolicy: "full_credit",
    finalAnswers: [{ expression: "2H2 + O2 = 2H2O" }],
    scorePoints: [{ id: "P1", title: "化学方程式", description: "", score: 2, type: "result", expected: "2H2 + O2 = 2H2O" }],
    deductions: [],
    ...overrides
  };
}

describe("Chemistry Pika Subject Pack & Verifier", () => {
  it("exports valid pika_v1 chemistry subject pack metadata with mhchem enabled", () => {
    expect(CHEMISTRY_SUBJECT_PACK).toBe(NAMED_CHEM_PACK);
    expect(CHEMISTRY_SUBJECT_PACK.packVersion).toBe("pika_v1");
    expect(CHEMISTRY_SUBJECT_PACK.id).toBe("chemistry");
    expect(CHEMISTRY_SUBJECT_PACK.rendererPolicy.enableMhchem).toBe(true);
    expect(CHEMISTRY_SUBJECT_PACK.verifierPolicy.supportsChemistryConservation).toBe(true);
    expect(CHEMISTRY_SUBJECT_PACK.confusableCharacters?.length).toBeGreaterThanOrEqual(10);
  });

  it("enforces atom conservation, charge conservation, simplest integer ratio, and reversible arrow rules", () => {
    // Balanced ionic & electrode equations
    expect(
      verifyChemistryEquation("2Fe^{2+} + Cl_2 = 2Fe^{3+} + 2Cl^-", "2Fe^{2+} + Cl_2 = 2Fe^{3+} + 2Cl^-").status
    ).toBe("equivalent");
    expect(
      verifyChemistryEquation("MnO4- + 8H+ + 5e- = Mn2+ + 4H2O", "MnO_4^- + 8H^+ + 5e^- = Mn^{2+} + 4H_2O").status
    ).toBe("equivalent");
    // Unbraced bare ion charges + swapped reactant order + complex ion brackets
    expect(
      verifyChemistryEquation("Cl2 + 2Fe2+ = 2Cl- + 2Fe3+", "2Fe^{2+} + Cl_2 = 2Fe^{3+} + 2Cl^-").status
    ).toBe("equivalent");
    expect(
      verifyChemistryEquation("Al(OH)3 + OH- = [Al(OH)4]-", "Al(OH)_3 + OH^- = [Al(OH)_4]^-").status
    ).toBe("equivalent");
    // Multi-choice letter sets (`BC`, `BF`, `CF`) must NOT be hijacked as chemical formulas
    expect(verifyChemistryAnswerAgainstRules("CB", [{ expression: "BC" }]).status).toBe("no_match");
    expect(verifyChemistryAnswerAgainstRules("FB", [{ expression: "BF" }]).status).toBe("no_match");

    // Unbalanced atoms
    const unbalanced = verifyChemistryEquation("H_2 + O_2 = H_2O", "2H_2 + O_2 = 2H_2O");
    expect(unbalanced.status).toBe("contradictory");
    expect(unbalanced.atomsBalanced).toBe(false);

    // Unbalanced ionic charge (atoms balanced, charge wrong: Fe^{2+} + Cl_2 = Fe^{3+} + 2Cl^- is unbalanced on Fe; test Fe^{3+} + Cu = Fe^{2+} + Cu^{2+})
    const chargeWrong = verifyChemistryEquation("Fe^{3+} + Cu = Fe^{2+} + Cu^{2+}", "2Fe^{3+} + Cu = 2Fe^{2+} + Cu^{2+}");
    expect(chargeWrong.status).toBe("contradictory");
    expect(chargeWrong.atomsBalanced).toBe(true);
    expect(chargeWrong.chargeBalanced).toBe(false);

    // Non-simplest integer ratio on regular equation
    const doubled = verifyChemistryEquation("4H_2 + 2O_2 = 4H_2O", "2H_2 + O_2 = 2H_2O");
    expect(doubled.status).toBe("contradictory");
    expect(doubled.reason).toContain("最简整数比");

    // Reversible arrow vs equals sign
    const wrongArrow = verifyChemistryEquation("NH_4^+ + H_2O = NH_3\\cdot H_2O + H^+", "NH_4^+ + H_2O \\rightleftharpoons NH_3\\cdot H_2O + H^+");
    expect(wrongArrow.status).toBe("contradictory");
    expect(wrongArrow.reason).toContain("可逆号");
  });

  it("verifies reaction conditions and gas/precipitate arrows when specified by reference", () => {
    const refCond = "CaCO_3 \\xlongequal{高温} CaO + CO_2\\uparrow";
    expect(verifyChemistryEquation("CaCO3 =(高温) CaO + CO2↑", refCond).status).toBe("equivalent");

    // Missing condition
    const missingCond = verifyChemistryEquation("CaCO3 = CaO + CO2↑", refCond);
    expect(missingCond.status).toBe("contradictory");
    expect(missingCond.conditionsMatched).toBe(false);

    // Missing gas arrow ↑
    const missingGas = verifyChemistryEquation("CaCO3 =(高温) CaO + CO2", refCond);
    expect(missingGas.status).toBe("contradictory");
    expect(missingGas.gasPrecipitateMatched).toBe(false);

    // Heating aliases (`\Delta` / `△` / `加热`) normalize equivalently
    expect(
      verifyChemistryEquation("2KMnO_4 \\xlongequal{\\Delta} K_2MnO_4 + MnO_2 + O_2\\uparrow", "2KMnO4 =(加热) K2MnO4 + MnO2 + O2↑").status
    ).toBe("equivalent");
  });

  it("verifies thermochemical equations with aggregation states and proportional ΔH scaling", () => {
    const refThermo = "2H_2(g) + O_2(g) = 2H_2O(l); \\Delta H = -571.6 kJ\\cdot mol^{-1}";

    // Legitimate 0.5x scaled coefficients with 0.5x scaled ΔH -> equivalent!
    expect(
      verifyChemistryEquation("H_2(g) + \\frac{1}{2}O_2(g) = H_2O(l) \\Delta H = -285.8 kJ/mol", refThermo).status
    ).toBe("equivalent");

    // Scaled coefficients WITHOUT scaling ΔH -> contradictory!
    const unscaledH = verifyChemistryEquation("H_2(g) + 1/2 O_2(g) = H_2O(l) \\Delta H = -571.6 kJ/mol", refThermo);
    expect(unscaledH.status).toBe("contradictory");
    expect(unscaledH.thermochemicalMatched).toBe(false);

    // Missing aggregation state
    const missingState = verifyChemistryEquation("2H_2 + O_2 = 2H_2O \\Delta H = -571.6 kJ/mol", refThermo);
    expect(missingState.status).toBe("contradictory");
    expect(missingState.reason).toContain("聚集状态");

    // Wrong aggregation state (`H2O(g)` vs `H2O(l)`)
    const wrongState = verifyChemistryEquation("2H_2(g) + O_2(g) = 2H_2O(g) \\Delta H = -571.6 kJ/mol", refThermo);
    expect(wrongState.status).toBe("contradictory");
    expect(wrongState.reason).toContain("聚集状态不一致");

    // Missing sign or missing `/mol` unit
    const missingSign = verifyChemistryEquation("2H_2(g) + O_2(g) = 2H_2O(l) \\Delta H = 571.6 kJ/mol", refThermo);
    expect(missingSign.status).toBe("contradictory");
    const missingPerMol = verifyChemistryEquation("2H_2(g) + O_2(g) = 2H_2O(l) \\Delta H = -571.6 kJ", refThermo);
    expect(missingPerMol.status).toBe("contradictory");
    expect(parseChemistryEquation(refThermo)?.enthalpy?.valueKjPerMol).toBeCloseTo(-571.6, 5);
  });

  it("enforces element symbol case sensitivity and high-frequency chemistry typo veto dictionary", () => {
    // Co vs CO strict case check
    expect(verifyChemistryAnswerAgainstRules("Co", [{ expression: "CO" }]).status).toBe("contradictory");
    expect(detectElementCaseError("Co", "CO")).toContain("Co(钴)");
    expect(verifyChemistryAnswerAgainstRules("CO", [{ expression: "CO" }]).status).toBe("equivalent");

    // High-frequency typo veto cases
    expect(checkChemistryTypoVeto("脂化反应", "酯化反应").vetoed).toBe(true);
    expect(checkChemistryTypoVeto("氨盐", "铵盐").vetoed).toBe(true);
    expect(checkChemistryTypoVeto("笨酚", "苯酚").vetoed).toBe(true);
    expect(checkChemistryTypoVeto("份酞", "酚酞").vetoed).toBe(true);
    expect(checkChemistryTypoVeto("臭水", "溴水").vetoed).toBe(true);
    expect(checkChemistryTypoVeto("甘锅", "坩埚").vetoed).toBe(true);
    expect(checkChemistryTypoVeto("蒸溜", "蒸馏").vetoed).toBe(true);
    expect(checkChemistryTypoVeto("萃聚", "萃取").vetoed).toBe(true);

    // Volumetric flask missing specification
    const noSpec = checkChemistryTypoVeto("容量瓶", "250 mL 容量瓶");
    expect(noSpec.vetoed).toBe(true);
    expect(noSpec.reason).toContain("未注明规格");
    expect(checkChemistryTypoVeto("250 mL 容量瓶", "250 mL 容量瓶").vetoed).toBe(false);
  });

  it("audits organic structural formulas for carbon tetravalence and functional group orientation traps", () => {
    // Valid organic formula
    expect(auditOrganicStructureFormula({ studentFormula: "CH3-CH2-CHO", referenceFormula: "CH3-CH2-CHO" }).valid).toBe(true);

    // Aldehyde -COH trap
    const cohTrap = auditOrganicStructureFormula({ studentFormula: "CH3-COH", referenceFormula: "CH3-CHO" });
    expect(cohTrap.valid).toBe(false);
    expect(cohTrap.orientationViolations[0]).toContain("-COH");

    // Carbon pentavalence trap (`CH3=CH2`, `CH4-CH3`)
    const fiveVal = auditOrganicStructureFormula({ studentFormula: "CH3=CH2" });
    expect(fiveVal.valid).toBe(false);
    expect(fiveVal.valenceViolations.length).toBeGreaterThan(0);

    // Ester directionality inversion (`CH3CH2COOCH3` vs `CH3COOCH2CH3`)
    const esterFlip = auditOrganicStructureFormula({
      studentFormula: "CH3CH2COOCH3",
      referenceFormula: "CH3COOCH2CH3"
    });
    expect(esterFlip.valid).toBe(false);
    expect(esterFlip.orientationViolations[0]).toContain("酯基");

    // Left hydroxyl orientation reversal
    const ohFlip = auditOrganicStructureFormula({ studentFormula: "OH-CH2-CH3", referenceFormula: "HO-CH2-CH3" });
    expect(ohFlip.valid).toBe(false);
  });

  it("integrates cleanly via chemistryVerifierPlugin for atomic veto and visual_diagram organic audit", () => {
    const sq = makeChemSubquestion({ finalAnswers: [{ expression: "酯化反应" }] });
    const out = chemistryVerifierPlugin.verifyAtomicAnswer?.({
      subject: "chemistry",
      gradingParadigm: "atomic_blank",
      studentExpr: "脂化反应",
      ambiguousCandidates: ["酯化反应", "脂化反应"],
      rules: sq.finalAnswers,
      subquestion: sq
    });
    expect(out?.summary.effectiveMatchStatus).toBe("contradictory");
    expect(out?.vetoReason).toContain("一票否决");
    expect(out?.extraConflictTriggers).toContain("score_sensitive_ambiguity");

    const orgSq = makeChemSubquestion({
      finalAnswerPolicy: "process_required",
      finalAnswers: [{ expression: "CH3-CHO" }]
    });
    const dummyRubric: Rubric = {
      title: "有机结构简式",
      recognizedQuestionText: "写出乙醛的结构简式",
      version: 1,
      status: "saved",
      questionType: "small",
      subject: "chemistry",
      gradingParadigm: "visual_diagram",
      totalScore: 2,
      subquestions: [orgSq],
      warnings: []
    };
    const diagAudit = chemistryVerifierPlugin.auditSubjectiveResponse?.({
      subject: "chemistry",
      gradingParadigm: "visual_diagram",
      subquestion: orgSq,
      rubric: dummyRubric,
      studentTranscription: "CH3-COH",
      pointDecisions: []
    });
    expect(diagAudit?.findings.some((f) => f.kind === "diagram_feature_missing")).toBe(true);
  });
});
