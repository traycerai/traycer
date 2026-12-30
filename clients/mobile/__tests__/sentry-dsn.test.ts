import { describe, expect, it } from "vitest";
import { sentryDsnFromEnv } from "../scripts/sentry-dsn";

const VALID = "https://abc123@o123.ingest.us.sentry.io/456789";

describe("sentryDsnFromEnv", () => {
  it("returns an empty string (reporting off) when the variable is unset or blank", () => {
    expect(sentryDsnFromEnv({}, "TRAYCER_MOBILE_SENTRY_DSN")).toBe("");
    expect(
      sentryDsnFromEnv(
        { TRAYCER_MOBILE_SENTRY_DSN: "" },
        "TRAYCER_MOBILE_SENTRY_DSN",
      ),
    ).toBe("");
    expect(
      sentryDsnFromEnv(
        { TRAYCER_MOBILE_SENTRY_DSN: "   " },
        "TRAYCER_MOBILE_SENTRY_DSN",
      ),
    ).toBe("");
  });

  it("returns a well-formed DSN, trimmed", () => {
    expect(
      sentryDsnFromEnv(
        { TRAYCER_MOBILE_SENTRY_DSN: ` ${VALID}\n` },
        "TRAYCER_MOBILE_SENTRY_DSN",
      ),
    ).toBe(VALID);
  });

  it("reads the website's own variable, and names it when the value is bad", () => {
    expect(
      sentryDsnFromEnv(
        { TRAYCER_WEB_SENTRY_DSN: VALID },
        "TRAYCER_WEB_SENTRY_DSN",
      ),
    ).toBe(VALID);
    expect(() =>
      sentryDsnFromEnv(
        { TRAYCER_WEB_SENTRY_DSN: "not a dsn" },
        "TRAYCER_WEB_SENTRY_DSN",
      ),
    ).toThrow(/TRAYCER_WEB_SENTRY_DSN is not a URL/);
  });

  it("rejects a value that is not a URL", () => {
    expect(() =>
      sentryDsnFromEnv(
        { TRAYCER_MOBILE_SENTRY_DSN: "not a dsn" },
        "TRAYCER_MOBILE_SENTRY_DSN",
      ),
    ).toThrow(/not a URL/);
  });

  it("rejects a non-https DSN", () => {
    expect(() =>
      sentryDsnFromEnv(
        {
          TRAYCER_MOBILE_SENTRY_DSN: "http://abc123@o123.ingest.sentry.io/456",
        },
        "TRAYCER_MOBILE_SENTRY_DSN",
      ),
    ).toThrow(/https/);
  });

  it("rejects a DSN with no public key", () => {
    expect(() =>
      sentryDsnFromEnv(
        {
          TRAYCER_MOBILE_SENTRY_DSN: "https://o123.ingest.sentry.io/456",
        },
        "TRAYCER_MOBILE_SENTRY_DSN",
      ),
    ).toThrow(/public key/);
  });

  it("rejects a legacy DSN carrying a secret key, which would ship inside the app", () => {
    expect(() =>
      sentryDsnFromEnv(
        {
          TRAYCER_MOBILE_SENTRY_DSN:
            "https://abc123:s3cret@o123.ingest.sentry.io/456",
        },
        "TRAYCER_MOBILE_SENTRY_DSN",
      ),
    ).toThrow(/secret key/);
  });

  it("rejects a DSN with no project id, which Sentry would silently refuse to send to", () => {
    expect(() =>
      sentryDsnFromEnv(
        {
          TRAYCER_MOBILE_SENTRY_DSN: "https://abc123@o123.ingest.sentry.io",
        },
        "TRAYCER_MOBILE_SENTRY_DSN",
      ),
    ).toThrow(/project id/);
    expect(() =>
      sentryDsnFromEnv(
        {
          TRAYCER_MOBILE_SENTRY_DSN: "https://abc123@o123.ingest.sentry.io/",
        },
        "TRAYCER_MOBILE_SENTRY_DSN",
      ),
    ).toThrow(/project id/);
  });

  it("rejects a non-numeric project id", () => {
    expect(() =>
      sentryDsnFromEnv(
        {
          TRAYCER_MOBILE_SENTRY_DSN:
            "https://abc123@o123.ingest.sentry.io/mobile",
        },
        "TRAYCER_MOBILE_SENTRY_DSN",
      ),
    ).toThrow(/project id/);
  });
});
