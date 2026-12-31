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

const SENTRY_DSN = "https://abc123@o123.ingest.us.sentry.io/456789";

describe("capacitor config native crash reporting", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("names a dev release and leaves the commit off when no environment is set", async () => {
    vi.stubEnv("TRAYCER_MOBILE_ENV", undefined);
    vi.stubEnv("TRAYCER_MOBILE_SENTRY_DSN", SENTRY_DSN);
    vi.stubEnv("VITE_APP_VERSION", "1.2.3");

    const reporting = crashReporting(await loadConfig());

    expect(reporting.dsn).toBe(SENTRY_DSN);
    expect(reporting.release).toBe("traycer-mobile@1.2.3");
    expect(reporting.environment).toBe("dev");
    expect(reporting.commit).toBe("");
  });

  it("names the staging environment and the checkout's commit", async () => {
    vi.stubEnv("TRAYCER_MOBILE_ENV", "staging");
    vi.stubEnv("TRAYCER_MOBILE_SENTRY_DSN", SENTRY_DSN);
    vi.stubEnv("VITE_APP_VERSION", "1.2.3");

    const reporting = crashReporting(await loadConfig());

    expect(reporting.dsn).toBe(SENTRY_DSN);
    expect(reporting.release).toBe("traycer-mobile@1.2.3");
    expect(reporting.environment).toBe("staging");
    expect(reporting.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it("leaves the dsn empty when none is set", async () => {
    vi.stubEnv("TRAYCER_MOBILE_ENV", undefined);
    vi.stubEnv("TRAYCER_MOBILE_SENTRY_DSN", undefined);
    vi.stubEnv("VITE_APP_VERSION", "1.2.3");

    const reporting = crashReporting(await loadConfig());

    expect(reporting.dsn).toBe("");
  });

  it("refuses a DSN when the version is missing", async () => {
    vi.stubEnv("TRAYCER_MOBILE_ENV", undefined);
    vi.stubEnv("TRAYCER_MOBILE_SENTRY_DSN", SENTRY_DSN);
    vi.stubEnv("VITE_APP_VERSION", undefined);

    await expect(loadConfig()).rejects.toThrow(/VITE_APP_VERSION is required/);
  });
});

function crashReporting(config: { plugins?: object }) {
  const plugins = config.plugins as
    | {
        TraycerCrashReporting?: {
          dsn: string;
          release: string;
          environment: string;
          commit: string;
        };
      }
    | undefined;
  const block = plugins?.TraycerCrashReporting;
  if (block === undefined) {
    throw new Error("TraycerCrashReporting missing");
  }
  return block;
}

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

it("keeps the installed app's origin, bundled page and inset behavior", async () => {
  const config = await loadConfig();
  expect(config.webDir).toBe("dist/web");
  expect(config.server).toMatchObject({
    iosScheme: "http",
    androidScheme: "http",
  });
  expect(config.server?.url).toBeUndefined();
  expect(config.plugins?.SystemBars?.insetsHandling).toBe("css");
  expect(config.plugins?.Keyboard?.resize).toBe("none");
});
