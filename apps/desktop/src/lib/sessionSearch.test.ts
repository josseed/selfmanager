import { describe, expect, test } from "bun:test";
import { highlight, queryWords, statusParam } from "./sessionSearch";

describe("highlight", () => {
  test("accent and case insensitive", () => {
    expect(highlight("Migración de Datos", "migracion datos")).toEqual([
      { text: "Migración", match: true }, { text: " de ", match: false }, { text: "Datos", match: true },
    ]);
  });
  test("no query or no match", () => {
    expect(highlight("hola", "")).toEqual([{ text: "hola", match: false }]);
    expect(highlight("hola", "zzz")).toEqual([{ text: "hola", match: false }]);
    expect(highlight("", "a")).toEqual([]);
  });
  test("overlapping words merge", () => {
    expect(highlight("abcd", "ab bc")).toEqual([{ text: "abc", match: true }, { text: "d", match: false }]);
  });
  test("query words", () => {
    expect(queryWords("  Árbol  X ")).toEqual(["arbol", "x"]);
  });
});

describe("statusParam", () => {
  test("maps chips", () => {
    expect(statusParam("all")).toBeUndefined();
    expect(statusParam("waiting")).toBe("waiting");
  });
});
