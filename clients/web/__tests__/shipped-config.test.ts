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
    ],
    [
      "production" as const,
      "https://server.traycer.ai",
      "https://app.traycer.ai",
    ],
  ])(
    "ships %s with no development shortcut",
    (environment, serverBaseUrl, webAppOrigin) => {
      const config = shippedConfig(environment, NO_CRASH_REPORTS);

      expect(config).toMatchObject({
        serverBaseUrl,
        webAppOrigin,
        artifactPages: null,
        devHost: null,
      });
      expect(JSON.stringify(config)).not.toMatch(
        /localhost|127\.0\.0\.1|\[::1\]/,
      );
    },
  );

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
    const comparison = compareHostVersions(
      version ?? MINIMUM_HOST_VERSION,
      MINIMUM_HOST_VERSION,
    );

    expect(
      version === null ||
        (STABLE_VERSION_PATTERN.test(version) &&
          comparison.comparable &&
          comparison.ordering !== "less"),
    ).toBe(true);
  });

  it("stops the build on an unknown TRAYCER_WEB_ENV", () => {
    expect(() => resolveWebEnvironment("prod")).toThrow("TRAYCER_WEB_ENV");
  });
});
