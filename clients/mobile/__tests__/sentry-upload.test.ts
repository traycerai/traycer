import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sentryUploadOptionsFromEnv } from "../scripts/sentry-upload";

const WEB_OUT = "/build/mobile/dist/web";

const CREDENTIALS = {
  SENTRY_ORG: "traycer",
  SENTRY_PROJECT: "traycer-mobile",
  SENTRY_AUTH_TOKEN: "sntrys_token",
  VITE_APP_VERSION: "1.5.7",
};

describe("sentryUploadOptionsFromEnv", () => {
  it("returns null when any credential is missing or blank", () => {
    expect(sentryUploadOptionsFromEnv({}, WEB_OUT)).toBeNull();
    expect(
      sentryUploadOptionsFromEnv({ VITE_APP_VERSION: "1.5.7" }, WEB_OUT),
    ).toBeNull();
    expect(
      sentryUploadOptionsFromEnv({ ...CREDENTIALS, SENTRY_ORG: "  " }, WEB_OUT),
    ).toBeNull();
    expect(
      sentryUploadOptionsFromEnv(
        { ...CREDENTIALS, SENTRY_PROJECT: "" },
        WEB_OUT,
      ),
    ).toBeNull();
    expect(
      sentryUploadOptionsFromEnv(
        { ...CREDENTIALS, SENTRY_AUTH_TOKEN: " \n" },
        WEB_OUT,
      ),
    ).toBeNull();
  });

  it("names the release from the trimmed version and deletes uploaded maps", () => {
    expect(
      sentryUploadOptionsFromEnv(
        {
          SENTRY_ORG: " traycer ",
          SENTRY_PROJECT: " traycer-mobile ",
          SENTRY_AUTH_TOKEN: " sntrys_token ",
          VITE_APP_VERSION: " 1.5.7 ",
        },
        WEB_OUT,
      ),
    ).toEqual({
      org: "traycer",
      project: "traycer-mobile",
      authToken: "sntrys_token",
      release: { name: "traycer-mobile@1.5.7" },
      sourcemaps: {
        filesToDeleteAfterUpload: [join(WEB_OUT, "**", "*.map")],
      },
    });
  });

  it("throws when credentials are set but the version is missing or blank", () => {
    const withoutVersion = {
      SENTRY_ORG: CREDENTIALS.SENTRY_ORG,
      SENTRY_PROJECT: CREDENTIALS.SENTRY_PROJECT,
      SENTRY_AUTH_TOKEN: CREDENTIALS.SENTRY_AUTH_TOKEN,
    };
    expect(() => sentryUploadOptionsFromEnv(withoutVersion, WEB_OUT)).toThrow(
      /VITE_APP_VERSION is required/,
    );
    expect(() =>
      sentryUploadOptionsFromEnv(
        { ...CREDENTIALS, VITE_APP_VERSION: "" },
        WEB_OUT,
      ),
    ).toThrow(/VITE_APP_VERSION is required/);
    expect(() =>
      sentryUploadOptionsFromEnv(
        { ...CREDENTIALS, VITE_APP_VERSION: "   " },
        WEB_OUT,
      ),
    ).toThrow(/VITE_APP_VERSION is required/);
  });
});
