import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  sentryReleaseFromEnv,
  sentryUploadOptionsFromEnv,
  sentryWorkerPluginOptions,
} from "../scripts/sentry-upload";

const WEB_OUT = "/build/mobile/dist/web";

const CREDENTIALS = {
  SENTRY_ORG: "traycer",
  SENTRY_PROJECT: "traycer-mobile",
  SENTRY_AUTH_TOKEN: "sntrys_token",
  VITE_APP_VERSION: "1.5.7",
};

describe("sentryReleaseFromEnv", () => {
  it("names the release from VITE_APP_VERSION", () => {
    expect(
      sentryReleaseFromEnv("traycer-mobile", { VITE_APP_VERSION: "1.2.3" }),
    ).toBe("traycer-mobile@1.2.3");
  });

  it("names the website's release with its own prefix", () => {
    expect(
      sentryReleaseFromEnv("traycer-web", { VITE_APP_VERSION: "1.2.3" }),
    ).toBe("traycer-web@1.2.3");
  });

  it("is empty when the version is unset or blank", () => {
    expect(sentryReleaseFromEnv("traycer-mobile", {})).toBe("");
    expect(
      sentryReleaseFromEnv("traycer-mobile", { VITE_APP_VERSION: "" }),
    ).toBe("");
    expect(
      sentryReleaseFromEnv("traycer-mobile", { VITE_APP_VERSION: "   " }),
    ).toBe("");
  });
});

describe("sentryUploadOptionsFromEnv", () => {
  it("returns null when any credential is missing or blank", () => {
    expect(
      sentryUploadOptionsFromEnv("traycer-mobile", {}, WEB_OUT),
    ).toBeNull();
    expect(
      sentryUploadOptionsFromEnv(
        "traycer-mobile",
        { VITE_APP_VERSION: "1.5.7" },
        WEB_OUT,
      ),
    ).toBeNull();
    expect(
      sentryUploadOptionsFromEnv(
        "traycer-mobile",
        { ...CREDENTIALS, SENTRY_ORG: "  " },
        WEB_OUT,
      ),
    ).toBeNull();
    expect(
      sentryUploadOptionsFromEnv(
        "traycer-mobile",
        { ...CREDENTIALS, SENTRY_PROJECT: "" },
        WEB_OUT,
      ),
    ).toBeNull();
    expect(
      sentryUploadOptionsFromEnv(
        "traycer-mobile",
        { ...CREDENTIALS, SENTRY_AUTH_TOKEN: " \n" },
        WEB_OUT,
      ),
    ).toBeNull();
  });

  it("hands the plugin the release name and the map cleanup glob", () => {
    expect(
      sentryUploadOptionsFromEnv(
        "traycer-mobile",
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
      telemetry: false,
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
    expect(() =>
      sentryUploadOptionsFromEnv("traycer-mobile", withoutVersion, WEB_OUT),
    ).toThrow(/VITE_APP_VERSION is required/);
    expect(() =>
      sentryUploadOptionsFromEnv(
        "traycer-mobile",
        { ...CREDENTIALS, VITE_APP_VERSION: "" },
        WEB_OUT,
      ),
    ).toThrow(/VITE_APP_VERSION is required/);
    expect(() =>
      sentryUploadOptionsFromEnv(
        "traycer-mobile",
        { ...CREDENTIALS, VITE_APP_VERSION: "   " },
        WEB_OUT,
      ),
    ).toThrow(/VITE_APP_VERSION is required/);
  });
});

describe("sentryWorkerPluginOptions", () => {
  it("stamps a worker build without uploading, releasing, or deleting maps", () => {
    const pageBuild = sentryUploadOptionsFromEnv(
      "traycer-mobile",
      CREDENTIALS,
      WEB_OUT,
    );
    expect(pageBuild).not.toBeNull();
    if (pageBuild === null) return;
    expect(sentryWorkerPluginOptions(pageBuild)).toEqual({
      org: "traycer",
      project: "traycer-mobile",
      authToken: "sntrys_token",
      telemetry: false,
      release: { inject: false, create: false, finalize: false },
      sourcemaps: { assets: [] },
    });
  });
});
