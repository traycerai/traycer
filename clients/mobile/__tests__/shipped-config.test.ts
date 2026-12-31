import { describe, expect, it } from "vitest";
import { shippedConfig } from "../scripts/shipped-config";

const crashOff = { sentryDsn: "", sentryRelease: "", buildCommit: "" };

describe("shipped mobile config", () => {
  it.each([
    ["staging" as const, "dev.traycer.ai", "traycer-staging"],
    ["production" as const, "traycer.ai", "traycer"],
  ])(
    "uses the supplied %s app for task links and keeps the native sign-in return",
    (environment, domain, returnScheme) => {
      const origin = `https://app.${domain}`;
      const baked = shippedConfig(environment, crashOff, "", origin);
      expect(baked).toMatchObject({
        webAppBaseUrl: origin,
        poolBaseUrl:
          environment === "production"
            ? ""
            : "wss://pool.sandbox.dev.traycer.ai/v1/session",
        signInUrl: `https://${domain}/sign-in`,
        returnScheme,
      });
    },
  );

  it.each(["production", "staging"] as const)(
    "omits task links without a %s release input",
    (environment) => {
      expect(
        shippedConfig(environment, crashOff, "", undefined).webAppBaseUrl,
      ).toBeNull();
    },
  );

  it.each([
    ["staging", "https://app.traycer.ai"],
    ["production", "https://app.dev.traycer.ai"],
    ["production", ""],
    ["staging", "http://app.dev.traycer.ai"],
    ["production", "https://app.traycer.ai/path"],
  ] as const)("refuses an invalid %s website %s", (environment, origin) => {
    expect(() => shippedConfig(environment, crashOff, "", origin)).toThrow(
      "TRAYCER_MOBILE_WEB_APP_BASE_URL",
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
      undefined,
    );

    expect(baked.sentryRelease).toBe("traycer-mobile@1.2.3");
  });
});
