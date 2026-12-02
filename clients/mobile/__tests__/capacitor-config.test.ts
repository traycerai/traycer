import { afterEach, describe, expect, it, vi } from "vitest";

// The inspection setting is computed when the module loads, so each case
// imports a fresh copy under its own environment.
async function loadConfig() {
  vi.resetModules();
  return (await import("../capacitor.config")).default;
}

describe("capacitor config page inspection", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("marks the page inspectable on both platforms in a staging build", async () => {
    vi.stubEnv("TRAYCER_MOBILE_ENV", "staging");

    const config = await loadConfig();

    expect(config.ios?.webContentsDebuggingEnabled).toBe(true);
    expect(config.android?.webContentsDebuggingEnabled).toBe(true);
  });

  it("leaves the setting out on both platforms in a production build", async () => {
    vi.stubEnv("TRAYCER_MOBILE_ENV", "production");

    const config = await loadConfig();

    expect(config.ios).not.toHaveProperty("webContentsDebuggingEnabled");
    expect(config.android).not.toHaveProperty("webContentsDebuggingEnabled");
  });

  it("leaves the setting out when no environment is set", async () => {
    vi.stubEnv("TRAYCER_MOBILE_ENV", undefined);

    const config = await loadConfig();

    expect(config.ios).not.toHaveProperty("webContentsDebuggingEnabled");
    expect(config.android).not.toHaveProperty("webContentsDebuggingEnabled");
  });
});

describe("capacitor config logging", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Capacitor's own default logs each plugin call's result in a debug build,
  // secure-storage reads included, so every build turns it off.
  it.each(["staging", "production", undefined])(
    "writes no plugin calls to the system log when TRAYCER_MOBILE_ENV is %s",
    async (env) => {
      vi.stubEnv("TRAYCER_MOBILE_ENV", env);

      const config = await loadConfig();

      expect(config.loggingBehavior).toBe("none");
      expect(config.ios).not.toHaveProperty("loggingBehavior");
      expect(config.android).not.toHaveProperty("loggingBehavior");
    },
  );
});
