import { describe, expect, it } from "vitest";
import { shippedConfig } from "../scripts/shipped-config";

describe("shipped mobile config", () => {
  it.each([
    ["staging" as const, "dev.traycer.ai", "traycer-staging"],
    ["production" as const, "traycer.ai", "traycer"],
  ])(
    "uses the %s app for task links and keeps the native sign-in return",
    (environment, domain, returnScheme) => {
      const baked = shippedConfig(
        environment,
        { sentryDsn: "", sentryRelease: "", buildCommit: "" },
        "",
      );
      expect(baked).toMatchObject({
        webAppBaseUrl: `https://app.${domain}`,
        poolBaseUrl: `wss://pool.sandbox.${domain}/v1/session`,
        signInUrl: `https://${domain}/sign-in`,
        returnScheme,
      });
    },
  );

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
