import { describe, expect, it, onTestFinished, vi } from "vitest";

describe("zod on the website", () => {
  // The page rules refuse `eval`, zod's probe for it is reported, and each
  // schema reads the setting as it is built.
  it("is told not to probe before any of the app's files load", async () => {
    vi.stubGlobal("__zod_globalConfig", undefined);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    let atLoad: unknown = null;
    vi.doMock("../src/signed-out-start", () => ({
      signInInsteadOfApp: () => null,
    }));
    vi.doMock("../src/app", () => {
      atLoad = Reflect.get(globalThis, "__zod_globalConfig");
      return { startApp: vi.fn() };
    });

    // The entry exports nothing, so it is loaded by name, not imported.
    await vi.importActual("../src/main");
    await vi.dynamicImportSettled();

    expect(atLoad).toEqual({ jitless: true });
  });
});
