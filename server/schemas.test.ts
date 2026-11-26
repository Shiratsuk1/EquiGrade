import { describe, expect, it } from "vitest";
import {
  compactDirectVisionGradeJsonSchema,
  directVisionGradeJsonSchema,
  directVisualReviewJsonSchema,
  evidenceJsonSchema,
  finalAnswerJudgementsJsonSchema,
  largeQuestionAnswerTriageJsonSchema,
  largeQuestionPointReviewJsonSchema,
  localNumericAnswerReviewJsonSchema,
  processJudgementJsonSchema,
  processJudgementWithCommentaryJsonSchema,
  rubricGenerationJsonSchema,
  rubricJsonSchema,
  responsesAgentGradeJsonSchema,
  responsesAgentVerifierJsonSchema,
  smallQuestionGradeJsonSchema,
  studentAnswerReconstructionJsonSchema,
  teacherCommentaryJsonSchema,
  unreadableLocalReviewJsonSchema,
  validateRubricTotals
} from "./schemas.js";
import {
  nextgenBlindPerceptionJsonSchema,
  nextgenConflictArbiterJsonSchema,
  nextgenDirectEvaluationJsonSchema,
  nextgenRubricEvaluationJsonSchema
} from "./nextgenGrading/schemas.js";

type JsonSchemaNode = {
  type?: string | string[];
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  items?: JsonSchemaNode;
  anyOf?: JsonSchemaNode[];
  oneOf?: JsonSchemaNode[];
};

function findMissingRequiredFields(schema: JsonSchemaNode, path = "root"): string[] {
  const missing: string[] = [];
  if (schema.type === "object" && schema.properties) {
    const required = new Set(schema.required ?? []);
    for (const property of Object.keys(schema.properties)) {
      if (!required.has(property)) missing.push(`${path}.${property}`);
    }
  }
  for (const [property, child] of Object.entries(schema.properties ?? {})) {
    missing.push(...findMissingRequiredFields(child, `${path}.properties.${property}`));
  }
  if (schema.items) missing.push(...findMissingRequiredFields(schema.items, `${path}.items`));
  for (const [index, child] of (schema.anyOf ?? []).entries()) {
    missing.push(...findMissingRequiredFields(child, `${path}.anyOf[${index}]`));
  }
  for (const [index, child] of (schema.oneOf ?? []).entries()) {
    missing.push(...findMissingRequiredFields(child, `${path}.oneOf[${index}]`));
  }
  return missing;
}

describe("strict model JSON Schemas", () => {
  it("requires every declared object property for provider strict mode", () => {
    const schemas = {
      compactDirectVisionGradeJsonSchema,
      directVisionGradeJsonSchema,
      directVisualReviewJsonSchema,
      evidenceJsonSchema,
      finalAnswerJudgementsJsonSchema,
      largeQuestionAnswerTriageJsonSchema,
      largeQuestionPointReviewJsonSchema,
      localNumericAnswerReviewJsonSchema,
      processJudgementJsonSchema,
      processJudgementWithCommentaryJsonSchema,
      rubricGenerationJsonSchema,
      rubricJsonSchema,
      responsesAgentGradeJsonSchema,
      responsesAgentVerifierJsonSchema,
      smallQuestionGradeJsonSchema,
      studentAnswerReconstructionJsonSchema,
      teacherCommentaryJsonSchema,
      unreadableLocalReviewJsonSchema,
      nextgenBlindPerceptionJsonSchema,
      nextgenDirectEvaluationJsonSchema,
      nextgenRubricEvaluationJsonSchema,
      nextgenConflictArbiterJsonSchema
    };
    const missing = Object.entries(schemas).flatMap(([name, schema]) => findMissingRequiredFields(schema as unknown as JsonSchemaNode, name));
    expect(missing).toEqual([]);
  });

  it("validateRubricTotals uses 1e-9 epsilon tolerance matching assertRubricIntegrity", () => {
    const validated = validateRubricTotals({
      title: "1.浮点分值测试",
      recognizedQuestionText: "题目",
      version: 1,
      status: "draft",
      questionType: "large",
      totalScore: 0.3,
      warnings: [],
      subquestions: [
        {
          id: "1",
          title: "(1)",
          maxScore: 0.3,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "1" }],
          scorePoints: [
            { id: "p1", title: "点1", description: "", score: 0.1, type: "formula", expected: "a", commonResponses: [], alternativeMethods: [], acceptedEquivalents: [] },
            { id: "p2", title: "点2", description: "", score: 0.2, type: "result", expected: "b", commonResponses: [], alternativeMethods: [], acceptedEquivalents: [] }
          ],
          deductions: []
        }
      ]
    });
    expect(validated.warnings).toEqual([]);

    const mismatched = validateRubricTotals({
      title: "2.分值不匹配测试",
      recognizedQuestionText: "题目",
      version: 1,
      status: "draft",
      questionType: "large",
      totalScore: 2,
      warnings: [],
      subquestions: [
        {
          id: "1",
          title: "(1)",
          maxScore: 1,
          finalAnswerPolicy: "full_credit",
          finalAnswers: [{ expression: "1" }],
          scorePoints: [
            { id: "p1", title: "点1", description: "", score: 0.5, type: "formula", expected: "a", commonResponses: [], alternativeMethods: [], acceptedEquivalents: [] }
          ],
          deductions: []
        }
      ]
    });
    expect(mismatched.warnings).toHaveLength(2);
  });
});
