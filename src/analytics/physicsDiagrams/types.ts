export type PhysicsDiagramId =
  | "conveyor-belt"
  | "projectile-arc"
  | "magnetic-deflection"
  | "spring-block-coupling"
  | "em-rail-induction";

export type ReadoutTone = "default" | "primary" | "success" | "warn" | "danger";

export interface PhysicsParamSpec {
  key: string;
  label: string;
  symbol: string;
  subscript?: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  decimals?: number;
}

export interface PhysicsPreset {
  id: string;
  label: string;
  description: string;
  values: Record<string, number>;
  /** Initial landmark ratio (0..1) or explicit time to pause on for immediate clarity */
  focusTimeRatio?: number;
}

export interface PhysicsLandmark {
  id: string;
  label: string;
  time: number;
  description: string;
}

export interface PhysicsReadoutItem {
  id: string;
  label: string;
  symbol: string;
  subscript?: string;
  value: string;
  unit: string;
  detail: string;
  tone?: ReadoutTone;
  highlight?: boolean;
}

export interface PhysicsPhaseBanner {
  phaseLabel: string;
  tone: ReadoutTone;
  formula: string;
  note: string;
}

export interface PhysicsSimulationResult<TState = unknown> {
  totalTime: number;
  landmarks: PhysicsLandmark[];
  summaryNote: string;
  stateAt(time: number): TState;
  readoutsAt(time: number): PhysicsReadoutItem[];
  phaseAt(time: number): PhysicsPhaseBanner;
}

export interface PhysicsRenderOptions {
  reduceMotion: boolean;
  showVectors: boolean;
  dpr: number;
}

export interface PhysicsDiagramTemplate<TState = unknown> {
  id: PhysicsDiagramId;
  name: string;
  shortName: string;
  category: string;
  subtitle: string;
  keywords: string[];
  formulaChips: Array<{ label: string; text: string }>;
  params: PhysicsParamSpec[];
  presets: PhysicsPreset[];
  defaultFocusRatio: number;
  solve(params: Record<string, number>): PhysicsSimulationResult<TState>;
  render(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    sim: PhysicsSimulationResult<TState>,
    params: Record<string, number>,
    time: number,
    options: PhysicsRenderOptions
  ): void;
}

export interface PhysicsTemplateMatchResult {
  templateId: PhysicsDiagramId;
  score: number;
  matchedKeywords: string[];
  reason: string;
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function sanitizeParams(
  specs: readonly PhysicsParamSpec[],
  raw: Record<string, number> | undefined
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const spec of specs) {
    const candidate = raw?.[spec.key];
    out[spec.key] = clampNumber(
      typeof candidate === "number" && Number.isFinite(candidate) ? candidate : spec.defaultValue,
      spec.min,
      spec.max
    );
  }
  return out;
}

export function getDefaultParams(specs: readonly PhysicsParamSpec[]): Record<string, number> {
  return sanitizeParams(specs, undefined);
}
