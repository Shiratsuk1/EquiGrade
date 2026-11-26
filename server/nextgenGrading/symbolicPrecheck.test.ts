import { describe, expect, it } from "vitest";
import type { SubquestionRubric } from "../../shared/types.js";
import { compareSymbolicExpressionsByProbing } from "./symbolicEvaluator.js";
import {
  countSignificantFigures,
  evaluateSingleExpressionAgainstRules,
  parseExactRadicalValue,
  runSymbolicPrecheckForSubquestion
} from "./symbolicPrecheck.js";

describe("NextGen symbolicPrecheck", () => {
  it("canonicalizes exact radical and rational-radical expressions without floating-point drift", () => {
    const r1 = parseExactRadicalValue("4\\sqrt{2}");
    const r2 = parseExactRadicalValue("2\\sqrt{8}");
    const r3 = parseExactRadicalValue("\\sqrt{32}");
    const rWrong = parseExactRadicalValue("2\\sqrt{5}");

    expect(r1).toEqual({ sign: 1, squaredNumerator: 32n, squaredDenominator: 1n });
    expect(r2).toEqual(r1);
    expect(r3).toEqual(r1);
    expect(rWrong).toEqual({ sign: 1, squaredNumerator: 20n, squaredDenominator: 1n });

    const f1 = parseExactRadicalValue("\\frac{2\\sqrt{10}}{5}");
    const f2 = parseExactRadicalValue("\\frac{2}{5}\\sqrt{10}");
    const f3 = parseExactRadicalValue("2√10/5");
    const f4 = parseExactRadicalValue("\\sqrt{\\frac{8}{5}}");

    expect(f1).toEqual({ sign: 1, squaredNumerator: 8n, squaredDenominator: 5n });
    expect(f2).toEqual(f1);
    expect(f3).toEqual(f1);
    expect(f4).toEqual(f1);
  });

  it("counts significant figures accurately across decimals and scientific notation", () => {
    expect(countSignificantFigures("5.0\\times 10^{14}")).toBe(2);
    expect(countSignificantFigures("3.3x10^-19")).toBe(2);
    expect(countSignificantFigures("3.00")).toBe(3);
    expect(countSignificantFigures("0.020")).toBe(2);
    expect(countSignificantFigures("1.70 V")).toBe(3);
  });

  it("matches unordered choice sets, exact radicals, sign policies, and scientific notation", () => {
    expect(
      evaluateSingleExpressionAgainstRules("DB", [{ expression: "BD" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("BC", [{ expression: "BD" }]).status
    ).toBe("contradictory");

    expect(
      evaluateSingleExpressionAgainstRules("2\\sqrt{8}", [{ expression: "4\\sqrt{2}" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("-2\\sqrt{8}", [{ expression: "4\\sqrt{2}" }]).status
    ).toBe("convention_unclear");
    expect(
      evaluateSingleExpressionAgainstRules("-2\\sqrt{8}", [{ expression: "4\\sqrt{2}", signPolicy: "magnitude_only" }]).status
    ).toBe("equivalent");

    expect(
      evaluateSingleExpressionAgainstRules("5.0x10^14", [{ expression: "5.0\\times 10^{14}" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("5.0x10^13", [{ expression: "5.0\\times 10^{14}" }]).status
    ).toBe("contradictory");
  });

  it("partitions ambiguous visual candidates into score-matching and non-matching sets", () => {
    const subquestion: SubquestionRubric = {
      id: "3",
      title: "(3)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "4\\sqrt{2}" }],
      scorePoints: [{ id: "P3", title: "第3空", description: "", score: 2, type: "result", expected: "4\\sqrt{2}" }],
      deductions: []
    };

    const summary = runSymbolicPrecheckForSubquestion({
      subquestion,
      effectiveExpression: "2\\sqrt{5}",
      ambiguousCandidates: ["2\\sqrt{8}", "2\\sqrt{5}"]
    });

    expect(summary.effectiveMatchStatus).not.toBe("equivalent");
    expect(summary.matchingCandidates).toEqual(["2\\sqrt{8}"]);
    expect(summary.nonMatchingCandidates).toEqual(["2\\sqrt{5}"]);
    expect(summary.promptDigest).toContain("匹配标答 [2\\sqrt{8}]");
    expect(summary.promptDigest).toContain("不匹配 [2\\sqrt{5}]");
  });

  it("separates numeric value equality from trailing-zero precision under precisionPolicy", () => {
    // Legacy / auto_from_context: "3" vs "3.00" must NOT stamp `equivalent`!
    const autoEval = evaluateSingleExpressionAgainstRules("3", [{ expression: "3.00" }]);
    expect(autoEval.status).toBe("no_match");
    expect(autoEval.valueRelation).toBe("exact_equal");
    expect(autoEval.precisionRelation).toBe("trailing_zero_or_sigfig_mismatch");

    // Explicit strict_decimals: "3" vs "3.00" is contradictory
    const strictEval = evaluateSingleExpressionAgainstRules("3", [{
      expression: "3.00",
      precisionPolicy: "strict_decimals"
    }]);
    expect(strictEval.status).toBe("contradictory");
    expect(strictEval.valueRelation).toBe("exact_equal");
    expect(strictEval.precisionRelation).toBe("trailing_zero_or_sigfig_mismatch");

    // Explicit value_only: "3" vs "3.00" is equivalent
    const valueOnlyEval = evaluateSingleExpressionAgainstRules("3", [{
      expression: "3.00",
      precisionPolicy: "value_only"
    }]);
    expect(valueOnlyEval.status).toBe("equivalent");
    expect(valueOnlyEval.valueRelation).toBe("exact_equal");

    // Exact decimal match: "3.00" vs "3.00" is equivalent
    const exactEval = evaluateSingleExpressionAgainstRules("3.00", [{ expression: "3.00" }]);
    expect(exactEval.status).toBe("equivalent");
    expect(exactEval.precisionRelation).toBe("exact_match");
  });

  it("evaluates legacy multi-blank tuple expressions elementwise without concatenating digits", () => {
    expect(parseExactRadicalValue("$4$  $4\\sqrt{2}$")).toBeNull();
    const tupleMatch = evaluateSingleExpressionAgainstRules(
      "$4$  $4\\sqrt{2}$",
      [{
        expression: "$v_0 = 4\\mathrm{m/s}$, $v = 4\\sqrt{2}\\mathrm{m/s}$",
        unit: "\\mathrm{m/s}",
        signPolicy: "magnitude_only"
      }]
    );
    expect(tupleMatch.status).toBe("equivalent");
    expect(tupleMatch.valueRelation).toBe("exact_equal");

    // Must NOT treat LaTeX thin space `\,` as a comma tuple delimiter!
    const sciWithThinSpace = evaluateSingleExpressionAgainstRules(
      "1.3×10^-19",
      [{ expression: "1.3\\times 10^{-19}\\,\\mathrm{J}" }]
    );
    expect(sciWithThinSpace.status).toBe("equivalent");
  });

  it("canonicalizes commutative symbolic factor order and optional composite SI units while rejecting wrong units and prose candidate noise", () => {
    // Commutative symbolic product under radical + composite unit \mathrm{m/s}
    expect(
      evaluateSingleExpressionAgainstRules(
        "\\sqrt{x_0 \\mu_0 g}\\ \\mathrm{m/s}",
        [{ expression: "v_B = \\sqrt{\\mu_0 g x_0}" }]
      ).status
    ).toBe("equivalent");

    // Wrong physical unit (48 m vs 48 J) must NEVER be equated
    expect(
      evaluateSingleExpressionAgainstRules(
        "W = 48\\,\\mathrm{m}",
        [{ expression: "48", unit: "J" }]
      ).status
    ).not.toBe("equivalent");

    // Natural-language commentary in ambiguousCandidates is sanitized out so it doesn't create fake nonMatchingCandidates
    const sqSymbolic: SubquestionRubric = {
      id: "1",
      title: "(1)",
      maxScore: 4,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "v_B = \\sqrt{\\mu_0 g x_0}" }],
      scorePoints: [{ id: "P1", title: "(1)", description: "", score: 4, type: "result", expected: "\\sqrt{\\mu_0 g x_0}" }],
      deductions: []
    };
    const summary = runSymbolicPrecheckForSubquestion({
      subquestion: sqSymbolic,
      effectiveExpression: "v_B = \\sqrt{x_0 \\mu_0 g}\\ \\mathrm{m/s}",
      ambiguousCandidates: ["右侧局部涂改已划除未采信，保留有效结论无其他竞争候选"]
    });
    expect(summary.effectiveMatchStatus).toBe("equivalent");
    expect(summary.matchingCandidates).toHaveLength(1);
    expect(summary.nonMatchingCandidates).toEqual([]);
  });

  it("proves physics algebraic identities via deterministic 6-point irrational probing while blocking trig unbinding and mismatched variable sets", () => {
    // 1. Kinetic energy fraction vs decimal + Unicode/LaTeX super-subscripts
    expect(
      evaluateSingleExpressionAgainstRules("\\frac{1}{2}mv_0^2", [{ expression: "0.5mv_0^2" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("E_k = 0.5mv₀²", [{ expression: "\\frac{1}{2}mv^2_0" }]).status
    ).toBe("equivalent");

    // 2. Distributive & associative expansions with radicals
    expect(
      evaluateSingleExpressionAgainstRules("(5-\\sqrt{10})mg", [{ expression: "mg(5-\\sqrt{10})" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("5mg-\\sqrt{10}mg", [{ expression: "(5-\\sqrt{10})mg" }]).status
    ).toBe("equivalent");

    // 3. Rational fraction addition & nested radicals
    expect(
      evaluateSingleExpressionAgainstRules("\\frac{mg}{2q}+\\frac{mg}{2q}", [{ expression: "\\frac{mg}{q}" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("2\\sqrt{2gL}", [{ expression: "\\sqrt{8gL}" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("\\sqrt[3]{8x_0^3}", [{ expression: "2x_0" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("2\\pi\\sqrt{\\frac{L}{g}}", [{ expression: "\\sqrt{\\frac{4\\pi^2 L}{g}}" }]).status
    ).toBe("equivalent");

    // 4. Trigonometric identities & degree-to-radian conversion
    expect(
      evaluateSingleExpressionAgainstRules("\\frac{mg\\sin\\theta}{\\cos\\theta}", [{ expression: "mg\\tan\\theta" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("mg\\sin 30^\\circ", [{ expression: "0.5mg" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("mg\\cos\\beta\\sin\\alpha", [{ expression: "mg\\sin\\alpha\\cos\\beta" }]).status
    ).toBe("equivalent");

    // 5. Regression guard: trig operator MUST stay bound to its own angle (`mg\sin\alpha\cos\beta` != `mg\sin\beta\cos\alpha`)
    const swappedTrig = evaluateSingleExpressionAgainstRules(
      "mg\\sin\\alpha\\cos\\beta",
      [{ expression: "mg\\sin\\beta\\cos\\alpha" }]
    );
    expect(swappedTrig.status).toBe("contradictory");
    expect(swappedTrig.valueRelation).toBe("unequal");

    // 6. Wrong numerical factor on identical symbolic variable set -> deterministic `contradictory`
    const wrongFactor = evaluateSingleExpressionAgainstRules(
      "\\frac{1}{2}mv_0^2",
      [{ expression: "mv_0^2" }]
    );
    expect(wrongFactor.status).toBe("contradictory");
    expect(wrongFactor.valueRelation).toBe("unequal");

    // 7. Sign inversion on symbolic expressions
    expect(compareSymbolicExpressionsByProbing("-mg\\tan\\theta", "\\frac{mg\\sin\\theta}{\\cos\\theta}")).toBe("sign_inverted");
    expect(
      evaluateSingleExpressionAgainstRules("-mg\\tan\\theta", [{ expression: "\\frac{mg\\sin\\theta}{\\cos\\theta}" }]).status
    ).toBe("convention_unclear");
    expect(
      evaluateSingleExpressionAgainstRules("-mg\\tan\\theta", [{
        expression: "\\frac{mg\\sin\\theta}{\\cos\\theta}",
        signPolicy: "magnitude_only"
      }]).status
    ).toBe("equivalent");

    // 8. Free-variable set equality guard & pure-number non-interference guard
    expect(evaluateSingleExpressionAgainstRules("Mg", [{ expression: "mg" }]).status).not.toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("\\frac{1}{2}at^2", [{ expression: "\\frac{1}{2}a" }]).status).not.toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("mg + 0\\cdot t", [{ expression: "mg" }]).status).toBe("equivalent");
    expect(compareSymbolicExpressionsByProbing("3", "3.00")).toBe("no_match");
  });

  it("blocks strippedPrefix from swallowing digits/decimals/radical coefficients while still stripping valid symbol prefixes", () => {
    const sq5: SubquestionRubric = {
      id: "1",
      title: "(1)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "5" }],
      scorePoints: [{ id: "P1", title: "(1)", description: "", score: 2, type: "result", expected: "5" }],
      deductions: []
    };
    const sq0: SubquestionRubric = { ...sq5, finalAnswers: [{ expression: "0" }] };
    const sqSqrt3: SubquestionRubric = { ...sq5, finalAnswers: [{ expression: "\\sqrt{3}" }] };
    const sq20: SubquestionRubric = { ...sq5, finalAnswers: [{ expression: "20" }] };

    // Must NEVER strip "25"->"5", "12.5"->"5", "10"->"0", "2\sqrt{3}"->"\sqrt{3}"
    expect(runSymbolicPrecheckForSubquestion({ subquestion: sq5, effectiveExpression: "25", ambiguousCandidates: ["12.5"] }).matchingCandidates).toEqual([]);
    expect(runSymbolicPrecheckForSubquestion({ subquestion: sq0, effectiveExpression: "10", ambiguousCandidates: [] }).matchingCandidates).toEqual([]);
    expect(runSymbolicPrecheckForSubquestion({ subquestion: sqSqrt3, effectiveExpression: "2\\sqrt{3}", ambiguousCandidates: [] }).matchingCandidates).toEqual([]);

    // Valid leading physics variable + explicit '=', whitespace, or ellipsis still strips cleanly
    const validPrefixSummary = runSymbolicPrecheckForSubquestion({
      subquestion: sq20,
      effectiveExpression: "k 20",
      ambiguousCandidates: ["F=…20", "k=20"]
    });
    expect(validPrefixSummary.matchingCandidates).toEqual(["k 20", "F=…20", "k=20"]);
  });

  it("fixes radical multiplication/division/unit/direction edge cases, unit conversions, cross-format sigfigs, and tolerance intervals", () => {
    // Radical: mandatory slash, right-hand factor, √2×2 != √22, direction & unit conflict rejection
    expect(parseExactRadicalValue("√2×2")).toEqual({ sign: 1, squaredNumerator: 8n, squaredDenominator: 1n });
    expect(parseExactRadicalValue("√22")).toEqual({ sign: 1, squaredNumerator: 22n, squaredDenominator: 1n });
    expect(parseExactRadicalValue("\\sqrt{3}\\times 2")).toEqual(parseExactRadicalValue("2\\sqrt{3}"));
    expect(parseExactRadicalValue("2sqrt(10)5")).toBeNull();
    expect(
      evaluateSingleExpressionAgainstRules("4\\sqrt{2}\\,\\text{向左}", [{ expression: "4\\sqrt{2}\\,\\text{向右}" }]).status
    ).toBe("contradictory");
    expect(
      evaluateSingleExpressionAgainstRules("4\\sqrt{2}\\,\\mathrm{m}", [{ expression: "4\\sqrt{2}", unit: "m/s" }]).status
    ).toBe("contradictory");

    // Unit conversion via SI 7D vector & rejection of arithmetic tails
    expect(evaluateSingleExpressionAgainstRules("36 km/h", [{ expression: "10 m/s" }]).status).toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("20 cm", [{ expression: "0.20 m" }]).status).toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("1.5 N/C", [{ expression: "1.5 V/m" }]).status).toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("2.0 eV", [{ expression: "3.2e-19 J" }]).status).toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("2.5\\cdot 10^{-2}", [{ expression: "0.025" }]).status).toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("0.025", [{ expression: "2.5\\times 10^{-2}" }]).status).toBe("equivalent");
    // Arithmetic tails must NOT be swallowed as units
    expect(evaluateSingleExpressionAgainstRules("10-100", [{ expression: "10" }]).status).not.toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("10/2", [{ expression: "10" }]).status).not.toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("48 m", [{ expression: "48", unit: "J" }]).status).toBe("contradictory");

    // Tuple stripping with repeated initial unit letters ("4 mm", "10 m/min")
    expect(
      evaluateSingleExpressionAgainstRules("4 mm, 8 mm", [{ expression: "4 mm, 8 mm", unit: "mm" }]).status
    ).toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("10 m/min, 20 m/min", [{ expression: "10 m/min, 20 m/min", unit: "m/min" }]).status
    ).toBe("equivalent");

    // Tolerance intervals (2.50~2.54, 2.52±0.02) vs signed dual root (±3)
    expect(evaluateSingleExpressionAgainstRules("2.52", [{ expression: "2.50~2.54" }]).status).toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("2.53", [{ expression: "2.52\\pm 0.02" }]).status).toBe("equivalent");
    expect(evaluateSingleExpressionAgainstRules("2.60", [{ expression: "2.52±0.02" }]).status).toBe("contradictory");
    expect(evaluateSingleExpressionAgainstRules("0", [{ expression: "±3" }]).status).not.toBe("equivalent");

    // Symbolic unit omission: do NOT silently strip reference unit unless preprinted
    expect(
      evaluateSingleExpressionAgainstRules("\\sqrt{2gh}", [{ expression: "\\sqrt{2gh}\\,\\mathrm{m/s}" }]).status
    ).not.toBe("equivalent");
    expect(
      evaluateSingleExpressionAgainstRules("\\sqrt{2gh}", [{ expression: "\\sqrt{2gh}\\,\\mathrm{m/s}", label: "单位已预印" }]).status
    ).toBe("equivalent");

    // significantFiguresExpected uses matchedRule rather than blindly taking rules[0]
    const multiRuleSq: SubquestionRubric = {
      id: "1",
      title: "(1)",
      maxScore: 2,
      finalAnswerPolicy: "full_credit",
      finalAnswers: [{ expression: "0.200 m" }, { expression: "20 cm" }],
      scorePoints: [{ id: "P1", title: "(1)", description: "", score: 2, type: "result", expected: "20 cm" }],
      deductions: []
    };
    const multiSummary = runSymbolicPrecheckForSubquestion({
      subquestion: multiRuleSq,
      effectiveExpression: "20 cm",
      ambiguousCandidates: []
    });
    expect(multiSummary.effectiveMatchStatus).toBe("equivalent");
    expect(multiSummary.significantFiguresExpected).toBe(2);
    expect(multiSummary.significantFiguresSatisfied).toBe(true);
  });

  it("handles symbolic evaluator upgrades: single-letter unit guard, LHS consistency, primes, decorators, right-assoc power, phase products, slash ambiguity, adaptive domain, and odd roots", () => {
    // Do NOT strip single-letter \mathrm{m} or \mathrm{V}
    expect(compareSymbolicExpressionsByProbing("2\\mathrm{m}", "2", true)).toBe("no_match");
    expect(compareSymbolicExpressionsByProbing("I\\mathrm{R}", "I", true)).toBe("no_match");

    // LHS consistency check when both sides provide explicit LHS
    expect(compareSymbolicExpressionsByProbing("v_A = \\sqrt{2gh}", "v_B = \\sqrt{2gh}")).toBe("no_match");
    expect(compareSymbolicExpressionsByProbing("v_A = \\sqrt{2gh}", "v_A = \\sqrt{2gh}")).toBe("equivalent");
    expect(compareSymbolicExpressionsByProbing("\\sqrt{2gh}", "v_A = \\sqrt{2gh}")).toBe("equivalent");

    // Post-subscript primes & decorators & right-associative exponentiation
    expect(compareSymbolicExpressionsByProbing("v_1' + E_k'", "E_k' + v_{1}'")).toBe("equivalent");
    expect(compareSymbolicExpressionsByProbing("\\overline{v} + \\vec{a}t", "\\bar{v} + at")).toBe("equivalent");
    expect(compareSymbolicExpressionsByProbing("\\overline{v}", "v")).toBe("no_match");
    expect(compareSymbolicExpressionsByProbing("a^b^c", "a^{(b^c)}")).toBe("equivalent");

    // Unparenthesized phase products & slash denominator ambiguity downgrade to `no_match` instead of `contradictory`
    expect(compareSymbolicExpressionsByProbing("I_m\\sin\\omega t", "I_m\\sin(\\omega t)")).toBe("equivalent");
    expect(compareSymbolicExpressionsByProbing("A\\cos 2\\omega t", "A\\cos(2\\omega t)")).toBe("equivalent");
    expect(compareSymbolicExpressionsByProbing("mv^2/2R", "\\frac{mv^2}{2R}")).toBe("no_match");

    // Adaptive feasible-domain probing (\arcsin(\mu), \sqrt{R^2 - r^2})
    expect(compareSymbolicExpressionsByProbing("\\arcsin(\\mu) + 0", "\\arcsin(\\mu)")).toBe("equivalent");
    expect(compareSymbolicExpressionsByProbing("\\sqrt{R^2 - r^2}", "\\sqrt{(R-r)(R+r)}")).toBe("equivalent");

    // Odd-denominator rational power on negative base
    expect(compareSymbolicExpressionsByProbing("(-x)^{1/3}", "-\\sqrt[3]{x}")).toBe("equivalent");
    expect(compareSymbolicExpressionsByProbing("(-x)^{2/3}", "x^{2/3}")).toBe("equivalent");
  });
});
