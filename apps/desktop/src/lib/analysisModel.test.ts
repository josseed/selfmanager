import { describe, expect, test } from "bun:test";
import { chooseProvider, modelsOf, sameModel } from "./analysisModel";

const providers = [
  { id: "claudeAgent", name: "Claude", models: ["claude-sonnet-5-5", "claude-opus-4-8"] },
  { id: "codex", name: "Codex", models: ["gpt-6.1-sol", "gpt-6-astra"] },
  { id: "vacio", name: "vacio", models: [] },
];

describe("proveedor y modelo del análisis", () => {
  test("modelsOf lista los modelos del proveedor", () => {
    expect(modelsOf(providers, "codex")).toEqual(["gpt-6.1-sol", "gpt-6-astra"]);
    expect(modelsOf(providers, "nada")).toEqual([]);
  });

  test("cambiar de proveedor preselecciona su primer modelo", () => {
    const cur = { provider: "claudeAgent", model: "claude-opus-4-8" };
    expect(chooseProvider(providers, cur, "codex")).toEqual({ provider: "codex", model: "gpt-6.1-sol" });
    expect(chooseProvider(providers, cur, "claudeAgent")).toEqual(cur);
    expect(chooseProvider(providers, cur, "vacio")).toEqual({ provider: "vacio", model: "" });
  });

  test("sameModel compara proveedor y modelo", () => {
    expect(sameModel({ provider: "a", model: "b" }, { provider: "a", model: "b" })).toBe(true);
    expect(sameModel({ provider: "a", model: "b" }, { provider: "a", model: "c" })).toBe(false);
  });
});
