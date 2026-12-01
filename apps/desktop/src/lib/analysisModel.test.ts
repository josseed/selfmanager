import { describe, expect, test } from "bun:test";
import { chooseModel, chooseProvider, modelsOf, sameModel, shownEffort } from "./analysisModel";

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

  test("sameModel compara proveedor, modelo y razonamiento", () => {
    expect(sameModel({ provider: "a", model: "b" }, { provider: "a", model: "b" })).toBe(true);
    expect(sameModel({ provider: "a", model: "b" }, { provider: "a", model: "c" })).toBe(false);
    expect(sameModel({ provider: "a", model: "b", effort: "low" }, { provider: "a", model: "b" })).toBe(false);
  });

  test("razonamiento: se muestra el de T3 si no hay uno elegido y se conserva al cambiar de modelo si el nuevo lo acepta", () => {
    const ps = [{ id: "c", name: "c", models: ["m1", "m2", "m3"], efforts: { m1: { options: ["low", "high"], default: "high" }, m2: { options: ["low", "medium"], default: "medium" } } }];
    expect(shownEffort(ps, { provider: "c", model: "m1" })).toBe("high");
    expect(shownEffort(ps, { provider: "c", model: "m3" })).toBeNull();
    expect(chooseModel(ps, { provider: "c", model: "m1", effort: "low" }, "c", "m2")).toEqual({ provider: "c", model: "m2", effort: "low" });
    expect(chooseModel(ps, { provider: "c", model: "m2", effort: "medium" }, "c", "m1")).toEqual({ provider: "c", model: "m1" });
    expect(chooseModel(ps, { provider: "c", model: "m1", effort: "low" }, "c", "m3")).toEqual({ provider: "c", model: "m3" });
  });
});
