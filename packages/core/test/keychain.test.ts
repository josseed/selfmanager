import { afterAll, describe, expect, test } from "bun:test";
import { createSecrets } from "../src/keychain";

describe.skipIf(process.platform !== "darwin")("keychain (Security.framework)", () => {
  const kc = createSecrets("dev.selfmanager.test");
  const accounts = ["t-basic", "t-unicode", "t-missing"];
  afterAll(async () => {
    for (const a of accounts) await kc.remove(a);
  });

  test("get de una cuenta inexistente devuelve null", async () => {
    expect(await kc.get("t-missing")).toBeNull();
  });
  test("set / get / sobrescribir / remove", async () => {
    await kc.set("t-basic", "uno");
    expect(await kc.get("t-basic")).toBe("uno");
    await kc.set("t-basic", "dos");
    expect(await kc.get("t-basic")).toBe("dos");
    await kc.remove("t-basic");
    expect(await kc.get("t-basic")).toBeNull();
  });
  test("remove de una cuenta inexistente no falla", async () => {
    await kc.remove("t-missing");
  });
  test("valores unicode", async () => {
    const v = "contraseña ñandú 🔐 日本語";
    await kc.set("t-unicode", v);
    expect(await kc.get("t-unicode")).toBe(v);
  });
});
