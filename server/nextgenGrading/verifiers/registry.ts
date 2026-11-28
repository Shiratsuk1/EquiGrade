import type { SubjectId } from "../../../shared/types.js";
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

const verifierPluginRegistry = new Map<SubjectId, SubjectVerifierPlugin>();

/**
 * Registers a pluggable subject verifier (atomic answer + subjective audit).
 * Dedicated subject modules (`server/nextgenGrading/verifiers/<subject>Verifier.ts`)
 * mount themselves through this registry without modifying core NextGen orchestration.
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
