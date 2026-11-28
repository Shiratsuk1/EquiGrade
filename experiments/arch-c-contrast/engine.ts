import type { AnalyticsTemplateSnapshot } from "../../server/historyStore.js";
import type { ModelConfigInput, TeacherReasoningEffort } from "../../shared/types.js";
import { buildStage1CohortFingerprints, type Stage1Options } from "./stage1Fingerprint.js";
import { selectContrastivePairs, type PairerOptions } from "./stage2Pairer.js";
import { runStage3ContrastiveMicroAnalysis } from "./stage3MicroAnalyzer.js";
import {
  backProjectDiagnosesToCohort,
  synthesizeLayeredPlaybook
} from "./stage4BackProjector.js";
import type {
  ArchCAblationMode,
  ArchCEngineResult,
  BackProjectedPattern,
  ContrastiveMicroDiagnosis,
  ModelCallTelemetry,
  Stage2PairSelectionResult
} from "./types.js";

export const ARCH_C_ENGINE_VERSION = "arch-c-contrast-v1.1";

export interface RunArchCEngineParams {
  template: AnalyticsTemplateSnapshot;
  modelConfig: ModelConfigInput;
  model: string;
  ablationMode?: ArchCAblationMode;
  reasoningEffort?: TeacherReasoningEffort;
  stage1Options?: Stage1Options;
  pairerOptions?: PairerOptions;
  stage3Concurrency?: number;
}

export async function runArchCDiagnosticEngine(
  params: RunArchCEngineParams
): Promise<ArchCEngineResult> {
  const {
    template,
    modelConfig,
    model,
    ablationMode = "full_contrastive",
    reasoningEffort = "low",
    stage3Concurrency = 3
  } = params;

  const startedAt = performance.now();
  const modelCalls: ModelCallTelemetry[] = [];

  // Stage 1: Deterministic Script Vectorization & Strategy Fingerprinting
  const stage1 = buildStage1CohortFingerprints(template, params.stage1Options);

  let stage2: Stage2PairSelectionResult;
  let stage3: ContrastiveMicroDiagnosis[] = [];
  let stage4Patterns: BackProjectedPattern[] = [];

  if (ablationMode === "ablation_no_contrastive_aggregate") {
    stage2 = selectContrastivePairs(stage1, {
      disabledPairTypes: [
        "same_score_divergent",
        "near_perfect_ceiling",
        "boundary_watershed",
        "cross_item_transfer"
      ]
    });
  } else {
    const effectivePairerOptions: PairerOptions =
      ablationMode === "ablation_no_watershed_no_backproj"
        ? {
            ...params.pairerOptions,
            disabledPairTypes: [
              ...(params.pairerOptions?.disabledPairTypes ?? []),
              "same_score_divergent",
              "boundary_watershed"
            ]
          }
        : params.pairerOptions ?? {};

    stage2 = selectContrastivePairs(stage1, effectivePairerOptions);

    if (stage2.selectedPairs.length > 0) {
      const s3Res = await runStage3ContrastiveMicroAnalysis({
        stage1,
        pairs: stage2.selectedPairs,
        modelConfig,
        model,
        reasoningEffort,
        concurrency: stage3Concurrency
      });
      stage3 = s3Res.diagnoses;
      modelCalls.push(...s3Res.telemetry);
    }

    stage4Patterns = backProjectDiagnosesToCohort({
      stage1,
      stage2,
      diagnoses: stage3,
      disableBackProjection: ablationMode === "ablation_no_watershed_no_backproj"
    });
  }

  const s4Playbook = await synthesizeLayeredPlaybook({
    stage1,
    stage2,
    stage3,
    stage4Patterns,
    ablationMode,
    modelConfig,
    model,
    reasoningEffort
  });
  modelCalls.push(s4Playbook.telemetry);

  return {
    architecture: "arch-c-contrast",
    engineVersion: ARCH_C_ENGINE_VERSION,
    ablationMode,
    generatedAt: new Date().toISOString(),
    templateId: template.id,
    templateTitle: template.title,
    questionType: stage1.questionType,
    modelName: model,
    totalDurationMs: Math.round(performance.now() - startedAt),
    modelCalls,
    stage1,
    stage2,
    stage3,
    stage4Patterns,
    playbook: s4Playbook.playbook
  };
}
