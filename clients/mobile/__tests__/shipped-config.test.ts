import { describe, expect, it } from "vitest";
import { shippedConfig } from "../scripts/shipped-config";

describe("shipped mobile pool endpoint", () => {
  it("ships staging and production each with its own pool endpoint", () => {
    const crashReportingOff = {
      sentryDsn: "",
      sentryRelease: "",
      buildCommit: "",
    };
    expect(shippedConfig("staging", crashReportingOff, "").poolBaseUrl).toBe(
      "wss://pool.sandbox.dev.traycer.ai/v1/session",
    );
    expect(shippedConfig("production", crashReportingOff, "").poolBaseUrl).toBe(
      "wss://pool.sandbox.traycer.ai/v1/session",
    );
  });

  it("carries the sentry release through", () => {
    const baked = shippedConfig(
      "staging",
      {
        sentryDsn: "https://abc123@o123.ingest.us.sentry.io/456789",
        sentryRelease: "traycer-mobile@1.2.3",
        buildCommit: "abc123",
      },
      "",
    );

    expect(baked.sentryRelease).toBe("traycer-mobile@1.2.3");
  });
});
