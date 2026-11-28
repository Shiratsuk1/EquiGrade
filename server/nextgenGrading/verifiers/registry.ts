import type { SubjectId } from "../../../shared/types.js";
import { biologyVerifierPlugin } from "./biologyVerifier.js";
import { chemistryVerifierPlugin } from "./chemistryVerifier.js";
import { chineseVerifierPlugin } from "./chineseVerifier.js";
import { englishVerifierPlugin } from "./englishVerifier.js";
import { geographyVerifierPlugin } from "./geographyVerifier.js";
import { historyVerifierPlugin } from "./historyVerifier.js";
import { mathVerifierPlugin } from "./mathVerifier.js";
import { politicsVerifierPlugin } from "./politicsVerifier.js";
import type {
  AtomicAnswerVerifyInput,
  AtomicAnswerVerifyOutput,
  SubjectVerifierPlugin,
  SubjectivePointAuditInput,
  SubjectivePointAuditOutput
} from "./types.js";

export type {
  AtomicAnswerVerifyInput,
  AtomicAnswerVerifyOutput,
  SubjectVerifierPlugin,
  SubjectiveAuditFindingKind,
  SubjectiveBandAssessmentSnapshot,
  SubjectivePointAuditFinding,
  SubjectivePointAuditInput,
  SubjectivePointAuditOutput,
  SubjectivePointDecisionSnapshot
} from "./types.js";

/**
 * Default modular subject verifier plugins mounted at startup.
 * Note: `physics` is intentionally NOT mounted here so physics NextGen grading
 * preserves 100% teacher-model autonomy with zero local symbolic overrides.
 */
const DEFAULT_SUBJECT_VERIFIERS: readonly SubjectVerifierPlugin[] = [
  mathVerifierPlugin,
  chemistryVerifierPlugin,
  biologyVerifierPlugin,
  chineseVerifierPlugin,
  englishVerifierPlugin,
  historyVerifierPlugin,
  politicsVerifierPlugin,
  geographyVerifierPlugin
];

const verifierPluginRegistry = new Map<SubjectId, SubjectVerifierPlugin>(
  DEFAULT_SUBJECT_VERIFIERS.map((plugin) => [plugin.subject, plugin])
);

/**
 * Registers or hot-replaces a pluggable subject verifier (atomic answer + subjective audit).
 */
export function registerSubjectVerifier(plugin: SubjectVerifierPlugin): void {
  verifierPluginRegistry.set(plugin.subject, plugin);
}

export function registerSubjectVerifiers(plugins: readonly SubjectVerifierPlugin[]): void {
  for (const plugin of plugins) {
    verifierPluginRegistry.set(plugin.subject, plugin);
  }
}

export function unregisterSubjectVerifier(subject: SubjectId): boolean {
  return verifierPluginRegistry.delete(subject);
}

export function clearSubjectVerifierRegistryForTests(): void {
  verifierPluginRegistry.clear();
}

export function resetSubjectVerifierRegistryForTests(): void {
  verifierPluginRegistry.clear();
  for (const plugin of DEFAULT_SUBJECT_VERIFIERS) {
    verifierPluginRegistry.set(plugin.subject, plugin);
  }
}

export function getSubjectVerifier(subject: SubjectId): SubjectVerifierPlugin | undefined {
  return verifierPluginRegistry.get(subject);
}

export function listSubjectVerifiers(): readonly SubjectVerifierPlugin[] {
  return [...verifierPluginRegistry.values()];
}

/**
 * Runs the registered subject atomic verifier if present.
 * Returns null if no plugin is registered or the plugin defers.
 */
export function runAtomicSubjectVerifier(
  input: AtomicAnswerVerifyInput
): AtomicAnswerVerifyOutput | null {
  const plugin = verifierPluginRegistry.get(input.subject);
  if (!plugin?.verifyAtomicAnswer) return null;
  return plugin.verifyAtomicAnswer(input);
}

/**
 * Runs the registered subject subjective/rubric auditor if present.
 * Returns null if no plugin is registered or the plugin defers.
 */
export function runSubjectiveSubjectAuditor(
  input: SubjectivePointAuditInput
): SubjectivePointAuditOutput | null {
  const plugin = verifierPluginRegistry.get(input.subject);
  if (!plugin?.auditSubjectiveResponse) return null;
  return plugin.auditSubjectiveResponse(input);
}
