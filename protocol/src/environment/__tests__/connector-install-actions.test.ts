import { describe, expect, it } from "vitest";
import {
  connectorInstallCallbackResponseReaderSchema,
  connectorInstallCallbackResponseSchema,
  connectorInstallCallbackTargetSchema,
  connectorServiceDisconnectBodySchema,
  connectorServiceDisconnectResponseReaderSchema,
  connectorServiceDisconnectResponseSchema,
  connectorInstallStartBodySchema,
  connectorInstallStartResponseReaderSchema,
  connectorInstallStartResponseSchema,
  sentryConnectorInstallStartResponseSchema,
  sentryConnectorInstallCallbackBodySchema,
  slackConnectorInstallStartResponseSchema,
  slackConnectorInstallCallbackBodySchema,
} from "@traycer/protocol/environment/connector-installs";

const STATE = "a".repeat(43);
const HTTPS_URL = "https://accounts.example.com/oauth/authorize";

describe("connector install action contracts", () => {
  it("accepts an empty start request and rejects client-selected fields", () => {
    expect(connectorInstallStartBodySchema.parse({})).toEqual({});
    for (const body of [
      { provider: "slack" },
      { environmentId: "environment-1" },
      { credentials: { token: "secret" } },
    ]) {
      expect(connectorInstallStartBodySchema.safeParse(body).success).toBe(
        false,
      );
    }
  });

  it("accepts HTTPS start URLs without userinfo and bounds their encoded bytes", () => {
    expect(
      connectorInstallStartResponseSchema.parse({ url: HTTPS_URL }),
    ).toEqual({ url: HTTPS_URL });
    for (const url of [
      "http://accounts.example.com/authorize",
      "https://user:password@accounts.example.com/authorize",
      "not a URL",
      "https://[",
    ]) {
      expect(() =>
        connectorInstallStartResponseSchema.safeParse({ url }),
      ).not.toThrow();
      expect(
        connectorInstallStartResponseSchema.safeParse({ url }).success,
      ).toBe(false);
    }

    const multibyteUrl = `https://accounts.example.com/${"é".repeat(4_090)}`;
    expect(multibyteUrl.length).toBeLessThan(8_192);
    expect(new TextEncoder().encode(multibyteUrl).byteLength).toBeGreaterThan(
      8_192,
    );
    expect(
      connectorInstallStartResponseSchema.safeParse({ url: multibyteUrl })
        .success,
    ).toBe(false);
    expect(
      connectorInstallStartResponseSchema.safeParse({
        url: `${HTTPS_URL}?token=credential`,
      }).success,
    ).toBe(true);
  });

  it("strips additive start response fields while the serializer stays strict", () => {
    expect(
      connectorInstallStartResponseReaderSchema.parse({
        url: HTTPS_URL,
        futureResponseFact: true,
      }),
    ).toEqual({ url: HTTPS_URL });
    expect(
      connectorInstallStartResponseSchema.safeParse({
        url: HTTPS_URL,
        credentials: { token: "secret" },
      }).success,
    ).toBe(false);
    expect(
      connectorInstallStartResponseSchema.safeParse({
        url: HTTPS_URL,
        futureResponseFact: true,
      }).success,
    ).toBe(false);
  });

  it("requires each provider start response to use its provider origin", () => {
    const slackUrl = "https://slack.com/oauth/v2/authorize";
    const sentryUrl = "https://sentry.io/oauth/authorize";
    expect(
      slackConnectorInstallStartResponseSchema.parse({ url: slackUrl }),
    ).toEqual({ url: slackUrl });
    expect(
      sentryConnectorInstallStartResponseSchema.parse({ url: sentryUrl }),
    ).toEqual({ url: sentryUrl });
    expect(
      slackConnectorInstallStartResponseSchema.safeParse({ url: sentryUrl })
        .success,
    ).toBe(false);
    expect(
      sentryConnectorInstallStartResponseSchema.safeParse({ url: slackUrl })
        .success,
    ).toBe(false);
  });

  it("validates Slack and Sentry callback bodies with provider-specific limits", () => {
    const slackBody = { state: STATE, code: "authorization-code" };
    expect(slackConnectorInstallCallbackBodySchema.parse(slackBody)).toEqual(
      slackBody,
    );
    expect(
      slackConnectorInstallCallbackBodySchema.safeParse({
        ...slackBody,
        code: "c".repeat(4_097),
      }).success,
    ).toBe(false);
    expect(
      slackConnectorInstallCallbackBodySchema.safeParse({
        ...slackBody,
        credentials: { token: "secret" },
      }).success,
    ).toBe(false);

    const sentryBody = {
      state: STATE,
      code: "SentryCode123",
      installationId: "install-123",
      orgSlug: "example-org",
    };
    expect(sentryConnectorInstallCallbackBodySchema.parse(sentryBody)).toEqual(
      sentryBody,
    );
    for (const invalidBody of [
      { ...sentryBody, code: "1234567" },
      { ...sentryBody, code: "c".repeat(257) },
      { ...sentryBody, installationId: "i".repeat(65) },
      { ...sentryBody, installationId: "invalid_id" },
      { ...sentryBody, orgSlug: "o".repeat(101) },
      { ...sentryBody, orgSlug: "invalid/slug" },
      { ...sentryBody, state: "short" },
      { ...sentryBody, accessToken: "secret" },
    ]) {
      expect(
        sentryConnectorInstallCallbackBodySchema.safeParse(invalidBody).success,
      ).toBe(false);
    }
  });

  it("accepts only the closed personal or team callback targets", () => {
    expect(
      connectorInstallCallbackTargetSchema.parse({ kind: "personal" }),
    ).toEqual({ kind: "personal" });
    expect(
      connectorInstallCallbackTargetSchema.parse({
        kind: "team",
        teamSlug: "engineering",
      }),
    ).toEqual({ kind: "team", teamSlug: "engineering" });
    for (const target of [
      { kind: "personal", teamSlug: "unexpected" },
      { kind: "team" },
      { kind: "team", teamSlug: "" },
      { kind: "team", teamSlug: "t".repeat(256) },
      { kind: "organization", teamSlug: "engineering" },
    ]) {
      expect(
        connectorInstallCallbackTargetSchema.safeParse(target).success,
      ).toBe(false);
    }
  });

  it("requires a positive revision and strips additive response fields recursively", () => {
    const response = {
      installKey: "slack:install:opaque",
      credentialRevision: 3,
      target: { kind: "team", teamSlug: "engineering" },
    } as const;
    expect(connectorInstallCallbackResponseSchema.parse(response)).toEqual(
      response,
    );
    for (const credentialRevision of [0, -1, 1.5]) {
      expect(
        connectorInstallCallbackResponseSchema.safeParse({
          ...response,
          credentialRevision,
        }).success,
      ).toBe(false);
    }

    const additive = {
      ...response,
      futureResponseFact: true,
      target: { ...response.target, futureTargetFact: true },
    };
    expect(
      connectorInstallCallbackResponseReaderSchema.parse(additive),
    ).toEqual(response);
    expect(
      connectorInstallCallbackResponseSchema.safeParse(additive).success,
    ).toBe(false);
    expect(
      connectorInstallCallbackResponseSchema.safeParse({
        ...response,
        accessToken: "secret",
      }).success,
    ).toBe(false);
  });

  it("keeps direct disconnect request and response contracts closed", () => {
    expect(connectorServiceDisconnectBodySchema.parse({})).toEqual({});
    expect(
      connectorServiceDisconnectBodySchema.safeParse({ provider: "sentry" })
        .success,
    ).toBe(false);

    expect(
      connectorServiceDisconnectResponseSchema.parse({
        status: "disconnected",
      }),
    ).toEqual({ status: "disconnected" });
    expect(
      connectorServiceDisconnectResponseSchema.safeParse({
        status: "connected",
      }).success,
    ).toBe(false);
    expect(
      connectorServiceDisconnectResponseSchema.safeParse({
        status: "disconnected",
        credentials: { token: "secret" },
      }).success,
    ).toBe(false);
    expect(
      connectorServiceDisconnectResponseReaderSchema.parse({
        status: "disconnected",
        futureResponseFact: true,
      }),
    ).toEqual({ status: "disconnected" });
  });
});
