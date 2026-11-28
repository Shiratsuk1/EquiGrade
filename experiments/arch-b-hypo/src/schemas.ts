export const STAGE2_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["hypotheses"],
  properties: {
    hypotheses: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "hypothesisId",
          "linkedSignalIds",
          "subquestionIds",
          "targetGroupDescription",
          "category",
          "claim",
          "proposedMentalModel",
          "expectedSupportingEvidence",
          "falsificationCriterion",
          "competingAlternativeExplanations",
          "initialSeedRecordIds"
        ],
        properties: {
          hypothesisId: { type: "string" },
          linkedSignalIds: { type: "array", items: { type: "string" } },
          subquestionIds: { type: "array", items: { type: "string" } },
          targetGroupDescription: { type: "string" },
          category: {
            type: "string",
            enum: [
              "mental_model_confusion",
              "subgroup_bifurcation",
              "boundary_or_condition_omission",
              "prerequisite_bridge_collapse",
              "cross_question_propagation_vs_cooccurrence",
              "high_scorer_blindspot",
              "representation_or_symbol_swap",
              "execution_or_algebra_bottleneck"
            ]
          },
          claim: { type: "string" },
          proposedMentalModel: { type: "string" },
          expectedSupportingEvidence: { type: "string" },
          falsificationCriterion: { type: "string" },
          competingAlternativeExplanations: { type: "array", items: { type: "string" } },
          initialSeedRecordIds: { type: "array", items: { type: "string" } }
        }
      }
    }
  }
} as const;

export const STAGE3_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdicts"],
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "hypothesisId",
          "verdict",
          "confidenceScore",
          "adjudicatedClaim",
          "scopeBoundary",
          "supportingRecordIds",
          "supportingCount",
          "counterexampleRecordIds",
          "counterexampleCount",
          "alternativeExplanations",
          "evidenceAnchors",
          "verdictRationale",
          "exclusionWarningForTeacher"
        ],
        properties: {
          hypothesisId: { type: "string" },
          verdict: {
            type: "string",
            enum: ["CONFIRMED", "REFINED", "FALSIFIED", "INSUFFICIENT_EVIDENCE"]
          },
          confidenceScore: { type: "number" },
          adjudicatedClaim: { type: "string" },
          scopeBoundary: { type: "string" },
          supportingRecordIds: { type: "array", items: { type: "string" } },
          supportingCount: { type: "integer" },
          counterexampleRecordIds: { type: "array", items: { type: "string" } },
          counterexampleCount: { type: "integer" },
          alternativeExplanations: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["explanation", "kind", "matchedRecordIds", "matchedCount", "assessment"],
              properties: {
                explanation: { type: "string" },
                kind: {
                  type: "string",
                  enum: [
                    "algebraic_slip",
                    "ocr_or_legibility_noise",
                    "blank_or_time_pressure",
                    "small_sample_chance",
                    "other_misconception",
                    "rubric_artifact"
                  ]
                },
                matchedRecordIds: { type: "array", items: { type: "string" } },
                matchedCount: { type: "integer" },
                assessment: { type: "string" }
              }
            }
          },
          evidenceAnchors: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["recordId", "subquestionId", "role", "verbatimQuote", "interpretation"],
              properties: {
                recordId: { type: "string" },
                subquestionId: { type: "string" },
                role: {
                  type: "string",
                  enum: ["supporting", "counterexample", "alternative_explanation", "noise_confounder"]
                },
                verbatimQuote: { type: "string" },
                interpretation: { type: "string" }
              }
            }
          },
          verdictRationale: { type: "string" },
          exclusionWarningForTeacher: { type: "string" }
        }
      }
    }
  }
} as const;

export const STAGE4_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "executiveSummary",
    "sampleScopeStatement",
    "dataQualityCaveats",
    "prescriptions",
    "lecturePacingPlan"
  ],
  properties: {
    executiveSummary: { type: "string" },
    sampleScopeStatement: { type: "string" },
    dataQualityCaveats: { type: "array", items: { type: "string" } },
    prescriptions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "prescriptionId",
          "sourceHypothesisId",
          "verdict",
          "subquestionIds",
          "title",
          "currentFaultyMentalModel",
          "targetMentalModel",
          "cognitiveConflictDemo",
          "correctModelingPath",
          "counterexampleAndExclusionNote",
          "tieredMicroDrills"
        ],
        properties: {
          prescriptionId: { type: "string" },
          sourceHypothesisId: { type: "string" },
          verdict: { type: "string", enum: ["CONFIRMED", "REFINED"] },
          subquestionIds: { type: "array", items: { type: "string" } },
          title: { type: "string" },
          currentFaultyMentalModel: { type: "string" },
          targetMentalModel: { type: "string" },
          cognitiveConflictDemo: {
            type: "object",
            additionalProperties: false,
            required: [
              "setupPrompt",
              "faultyScriptQuote",
              "faultyRecordId",
              "contrastScriptQuote",
              "contrastRecordId",
              "conflictQuestionForClass",
              "boardContrastLatex"
            ],
            properties: {
              setupPrompt: { type: "string" },
              faultyScriptQuote: { type: "string" },
              faultyRecordId: { type: "string" },
              contrastScriptQuote: { type: "string" },
              contrastRecordId: { type: "string" },
              conflictQuestionForClass: { type: "string" },
              boardContrastLatex: { type: "string" }
            }
          },
          correctModelingPath: { type: "array", items: { type: "string" } },
          counterexampleAndExclusionNote: { type: "string" },
          tieredMicroDrills: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["tier", "targetSubgroup", "problemLatex", "expectedAnswerLatex", "diagnosticCheck"],
              properties: {
                tier: { type: "string", enum: ["remedial_floor", "core_concept_fix", "transfer_challenge"] },
                targetSubgroup: { type: "string" },
                problemLatex: { type: "string" },
                expectedAnswerLatex: { type: "string" },
                diagnosticCheck: { type: "string" }
              }
            }
          }
        }
      }
    },
    lecturePacingPlan: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "stepOrder",
          "minutes",
          "segmentTitle",
          "targetSubgroup",
          "priority",
          "classroomAction",
          "linkedPrescriptionIds"
        ],
        properties: {
          stepOrder: { type: "integer" },
          minutes: { type: "number" },
          segmentTitle: { type: "string" },
          targetSubgroup: { type: "string" },
          priority: { type: "string", enum: ["critical", "moderate", "brief"] },
          classroomAction: { type: "string" },
          linkedPrescriptionIds: { type: "array", items: { type: "string" } }
        }
      }
    }
  }
} as const;
