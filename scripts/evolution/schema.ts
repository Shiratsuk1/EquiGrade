import type { QuestionType, Rubric } from "../../shared/types.js";

export type EvolutionSampleSource =
  | "local_physics_messy"
  | "local_physics_history"
  | "external_hme100k_trap"
  | "external_fermat";

export type EvolutionSplit = "unassigned" | "train" | "val" | "test";

export type ScreeningBucket =
  | "contested_priority"
  | "consensus_fast"
  | "external_verified";

export interface SubquestionPointDecisionSummary {
  pointId: string;
  title: string;
  maxScore: number;
  awardedScore: number;
  status: string;
  reason: string;
}

export interface SubquestionPredictionSummary {
  subquestionId: string;
  title: string;
  maxScore: number;
  referenceAnswers: string[];
  acceptedEquivalents?: string[];
  rubricRuleSummary?: string;
  pointDecisions?: SubquestionPointDecisionSummary[];
  legacyAnswer: string;
  legacyStatus: "correct" | "incorrect" | "missing" | "uncertain" | "";
  legacyScore: number;
  nextgenFinalAnswer?: string;
  nextgenStatus?: "correct" | "incorrect" | "missing" | "uncertain";
  nextgenScore?: number;
  nextgenReason?: string;
  resolutionStage?: string;
  blindEffectiveAnswer: string;
  blindPresence: string;
  blindClarity: string;
  blindConfidence: number;
  struckOutSegments: string[];
  ambiguousCandidates: string[];
  symbolicStatus: "equivalent" | "contradictory" | "convention_unclear" | "no_match" | "skipped";
  symbolicReason: string;
  inferredBlindStatus: "correct" | "incorrect" | "missing" | "uncertain";
  inferredBlindScore: number;
  cropFile?: string;
  hasDisagreement: boolean;
  disagreementNote?: string;
}

export interface GroundTruthSubquestion {
  subquestionId: string;
  actualStudentText: string;
  hasStruckOutInk: boolean;
  isPriorTrap: boolean;
  expectedStatus: "correct" | "incorrect" | "missing";
  awardedScore: number;
  maxScore: number;
  pointScores?: Record<string, number>;
  note?: string;
}

export interface GroundTruthLabel {
  lockedBy: "human_jiaqi" | "dataset_gold";
  lockedAt: string;
  totalScore: number;
  maxScore: number;
  subquestions: GroundTruthSubquestion[];
  overallNote?: string;
}

export interface EvolutionSample {
  sampleId: string;
  source: EvolutionSampleSource;
  split: EvolutionSplit;
  questionType: QuestionType;
  templateId: string;
  templateTitle: string;
  questionText: string;
  referenceText: string;
  rubric: Rubric;
  questionImageRelPaths?: string[];
  referenceImageRelPaths?: string[];
  imageRelPath: string;
  anchorMapRelPath?: string;
  imageMimeType: string;
  imageSha256: string;
  screening: {
    bucket: ScreeningBucket;
    severityScore: number;
    disagreementReasons: string[];
    legacyTotalScore: number;
    legacyMaxScore: number;
    legacyStatus: string;
    probeModel?: string;
    subquestions: SubquestionPredictionSummary[];
  };
  suggestedTruth: Omit<GroundTruthLabel, "lockedBy" | "lockedAt">;
  groundTruth: GroundTruthLabel | null;
}

export interface EvolutionDatasetManifest {
  version: 1;
  createdAt: string;
  updatedAt: string;
  samples: EvolutionSample[];
}
