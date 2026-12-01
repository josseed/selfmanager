import type { AnalysisView } from "@selfmanager/core/src/contract";

export type ModelChoice = AnalysisView["model"];
type Providers = AnalysisView["providers"];

/** Models of a provider, [] when it is unknown. */
export function modelsOf(providers: Providers, provider: string): string[] {
  return providers.find((p) => p.id === provider)?.models ?? [];
}

/** Reasoning levels of a model and T3's default for it; null when the model takes none. */
export function effortsOf(providers: Providers, provider: string, model: string): { options: string[]; default: string | null } | null {
  return providers.find((p) => p.id === provider)?.efforts?.[model] ?? null;
}

/** Effort shown as selected: the chosen one, else T3's default for the model. */
export const shownEffort = (providers: Providers, c: ModelChoice) => c.effort ?? effortsOf(providers, c.provider, c.model)?.default ?? null;

/** Picking a model keeps the chosen effort when that model accepts it; otherwise it falls back to T3's default. */
export function chooseModel(providers: Providers, current: ModelChoice, provider: string, model: string): ModelChoice {
  const levels = effortsOf(providers, provider, model)?.options ?? [];
  return current.effort && levels.includes(current.effort) ? { provider, model, effort: current.effort } : { provider, model };
}

/** Changing provider preselects its first model; the current one is kept when it already belongs to it. */
export function chooseProvider(providers: Providers, current: ModelChoice, provider: string): ModelChoice {
  if (provider === current.provider) return current;
  return chooseModel(providers, current, provider, modelsOf(providers, provider)[0] ?? "");
}

export const sameModel = (a: ModelChoice, b: ModelChoice) => a.provider === b.provider && a.model === b.model && (a.effort ?? null) === (b.effort ?? null);

/** Recommended for the analysis (see DEFAULT_MODEL in the core): verifies in git/GitHub at a third of opus' cost. */
export const RECOMMENDED = { model: "claude-sonnet-5-5", effort: "high" };

export const EFFORT_LABELS: Record<string, string> = { low: "Bajo", medium: "Medio", high: "Alto", xhigh: "Muy alto", max: "Máximo" };
