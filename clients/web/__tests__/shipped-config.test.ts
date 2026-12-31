import { describe, expect, it } from "vitest";
import { MINIMUM_HOST_VERSION } from "@traycer/protocol/host/minimum-host-version";
import {
  compareHostVersions,
  STABLE_VERSION_PATTERN,
} from "@traycer/protocol/host/version-order";
import {
  resolveWebEnvironment,
  shippedConfig,
} from "../scripts/shipped-config";

const NO_CRASH_REPORTS = { sentryDsn: "", sentryRelease: "", buildCommit: "" };

describe("shipped web config", () => {
  it.each([
    [
      "staging" as const,
      "https://app.dev.traycer.ai/server-api",
      "https://app.dev.traycer.ai",
      "wss://pool.sandbox.dev.traycer.ai/v1/session",
    ],
    [
      "production" as const,
      "https://server.traycer.ai",
      "https://app.traycer.ai",
      "wss://pool.sandbox.traycer.ai/v1/session",
    ],
  ])(
    "ships %s with no development shortcut",
    (environment, serverBaseUrl, webAppOrigin, poolBaseUrl) => {
      const config = shippedConfig(environment, NO_CRASH_REPORTS);

      expect(config).toMatchObject({
        serverBaseUrl,
        webAppOrigin,
        poolBaseUrl,
        devHost: null,
      });
      expect(JSON.stringify(config)).not.toMatch(
        /localhost|127\.0\.0\.1|\[::1\]/,
      );
    },
  );

  it("uses a separate HTTPS folder site for each app origin", () => {
    const staging = shippedConfig("staging", NO_CRASH_REPORTS);
    const production = shippedConfig("production", NO_CRASH_REPORTS);
    expect(staging.artifactPages).toBe("https://*.dev.traycerusercontent.com");
    expect(production.artifactPages).toMatch(/^https:\/\/\*\.[a-z0-9-]+\.com$/);
    expect(production.artifactPages).not.toBe(staging.artifactPages);
  });

  it("asks an old computer for no release on staging", () => {
    expect(
      shippedConfig("staging", NO_CRASH_REPORTS).hostRepairVersion,
    ).toBeNull();
  });

  it("asks an old computer only for a stable release this app can talk to", () => {
    const version = shippedConfig(
      "production",
      NO_CRASH_REPORTS,
    ).hostRepairVersion;
    if (version === null) throw new Error("No production repair release");
    expect(version).toMatch(STABLE_VERSION_PATTERN);
    const comparison = compareHostVersions(version, MINIMUM_HOST_VERSION);
    expect(comparison.comparable && comparison.ordering !== "less").toBe(true);
  });

  it("stops the build on an unknown TRAYCER_WEB_ENV", () => {
    expect(() => resolveWebEnvironment("prod")).toThrow("TRAYCER_WEB_ENV");
  });
});
