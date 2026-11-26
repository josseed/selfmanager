import type { AnalysisView } from "@selfmanager/core/src/contract";

export type ModelChoice = AnalysisView["model"];
type Providers = AnalysisView["providers"];

/** Models of a provider, [] when it is unknown. */
export function modelsOf(providers: Providers, provider: string): string[] {
  return providers.find((p) => p.id === provider)?.models ?? [];
}

/** Changing provider preselects its first model; the current one is kept when it already belongs to it. */
export function chooseProvider(providers: Providers, current: ModelChoice, provider: string): ModelChoice {
  if (provider === current.provider) return current;
  return { provider, model: modelsOf(providers, provider)[0] ?? "" };
}

export const sameModel = (a: ModelChoice, b: ModelChoice) => a.provider === b.provider && a.model === b.model;
