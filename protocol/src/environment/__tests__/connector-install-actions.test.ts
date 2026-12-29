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
  sentryConnectorInstallStartResponseReaderSchema,
  sentryConnectorInstallStartResponseSchema,
  sentryConnectorInstallCallbackBodySchema,
  slackConnectorInstallStartResponseSchema,
  slackConnectorInstallCallbackBodySchema,
  slackPersonLinkCallbackBodySchema,
  slackPersonLinkCallbackResponseReaderSchema,
  slackPersonLinkCallbackResponseSchema,
  slackPersonLinkStartBodySchema,
  slackPersonLinkStartResponseReaderSchema,
  slackPersonLinkStartResponseSchema,
} from "@traycer/protocol/environment/connector-installs";

const STATE = "a".repeat(43);
const HTTPS_URL = "https://accounts.example.com/oauth/authorize";
const SERVER_ID = "550e8400-e29b-41d4-a716-446655440000";
const INSTALL_KEY = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OWNERSHIP_GENERATION = "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b";
const actionSnapshot = {
  tools: { serverId: SERVER_ID, updatedAt: "2026-12-12T08:30:00.000Z" },
  install: {
    installKey: INSTALL_KEY,
    ownershipGeneration: OWNERSHIP_GENERATION,
    credentialRevision: 3,
  },
} as const;
const noSnapshot = { tools: null, install: null } as const;

describe("connector install action contracts", () => {
  it("requires the observed action snapshot on start and rejects client-selected fields", () => {
    expect(connectorInstallStartBodySchema.parse({ actionSnapshot })).toEqual({
      actionSnapshot,
    });
    expect(
      connectorInstallStartBodySchema.parse({ actionSnapshot: noSnapshot }),
    ).toEqual({ actionSnapshot: noSnapshot });
    for (const body of [
      {},
      { provider: "slack", actionSnapshot },
      { environmentId: "environment-1", actionSnapshot },
      { credentials: { token: "secret" }, actionSnapshot },
    ]) {
      expect(connectorInstallStartBodySchema.safeParse(body).success).toBe(
        false,
      );
    }
  });

  it("requires a strict, well-formed action snapshot on start and disconnect", () => {
    const { tools, install } = actionSnapshot;
    const malformed = [
      {},
      { tools },
      { install },
      { ...actionSnapshot, environmentId: "environment-1" },
      { tools: { ...tools, extra: true }, install },
      { tools, install: { ...install, extra: true } },
      { tools: { serverId: SERVER_ID }, install },
      { tools: { ...tools, serverId: "mcp-server-1" }, install },
      { tools: { ...tools, serverId: "" }, install },
      { tools: { ...tools, updatedAt: "not-a-timestamp" }, install },
      { tools: { ...tools, updatedAt: "2026-12-12T08:30:00" }, install },
      // Otherwise valid: only the non-UTC offset is refused.
      { tools: { ...tools, updatedAt: "2026-12-12T14:00:00+05:30" }, install },
      { tools, install: { ...install, installKey: "slack:install:opaque" } },
      { tools, install: { ...install, ownershipGeneration: "generation-1" } },
      ...[0, -1, 1.5].map((credentialRevision) => ({
        tools,
        install: { ...install, credentialRevision },
      })),
    ];
    for (const snapshot of malformed) {
      expect(
        connectorInstallStartBodySchema.safeParse({ actionSnapshot: snapshot })
          .success,
      ).toBe(false);
      expect(
        connectorServiceDisconnectBodySchema.safeParse({
          actionSnapshot: snapshot,
        }).success,
      ).toBe(false);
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

  it("rejects malformed URLs before a provider checks the origin", () => {
    const linearStart = connectorInstallStartResponseSchema.refine(
      ({ url }) => new URL(url).origin === "https://linear.app",
    );
    expect(linearStart.safeParse({ url: "not a URL" }).success).toBe(false);
    expect(linearStart.safeParse({ url: HTTPS_URL }).success).toBe(false);
    const url = "https://linear.app/oauth/authorize";
    expect(linearStart.parse({ url })).toEqual({ url });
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

  it("requires the Slack start response to use the Slack origin", () => {
    const slackUrl = "https://slack.com/oauth/v2/authorize";
    expect(
      slackConnectorInstallStartResponseSchema.parse({ url: slackUrl }),
    ).toEqual({ url: slackUrl });
    expect(
      slackConnectorInstallStartResponseSchema.safeParse({
        url: "https://sentry.io/oauth/authorize",
      }).success,
    ).toBe(false);
  });

  it("answers a Sentry start with consent at the exact Sentry origin or a connected outcome", () => {
    const sentryUrl = "https://sentry.io/oauth/authorize";
    const authorization = { kind: "authorization_required", url: sentryUrl };
    for (const schema of [
      sentryConnectorInstallStartResponseSchema,
      sentryConnectorInstallStartResponseReaderSchema,
    ]) {
      expect(schema.parse(authorization)).toEqual(authorization);
      expect(schema.parse({ kind: "connected" })).toEqual({
        kind: "connected",
      });
      for (const response of [
        { url: sentryUrl },
        { kind: "unknown", url: sentryUrl },
        { kind: "authorization_required" },
        { ...authorization, url: "https://slack.com/oauth/v2/authorize" },
        { ...authorization, url: "http://sentry.io/oauth/authorize" },
        {
          ...authorization,
          url: "https://sentry.io.attacker.example/oauth/authorize",
        },
        {
          ...authorization,
          url: "https://user:password@sentry.io/oauth/authorize",
        },
        { ...authorization, url: "not a URL" },
      ]) {
        expect(schema.safeParse(response).success).toBe(false);
      }
    }
  });

  it("keeps the Sentry start serializer strict and lets the reader strip additive fields", () => {
    const sentryUrl = "https://sentry.io/oauth/authorize";
    const authorization = { kind: "authorization_required", url: sentryUrl };
    for (const response of [
      { ...authorization, futureResponseFact: true },
      { ...authorization, credentials: { token: "secret" } },
      { kind: "connected", url: sentryUrl },
      { kind: "connected", futureResponseFact: true },
    ]) {
      expect(
        sentryConnectorInstallStartResponseSchema.safeParse(response).success,
      ).toBe(false);
    }

    expect(
      sentryConnectorInstallStartResponseReaderSchema.parse({
        ...authorization,
        futureResponseFact: true,
      }),
    ).toEqual(authorization);
    // A connected outcome carries no URL, even from a newer server.
    expect(
      sentryConnectorInstallStartResponseReaderSchema.parse({
        kind: "connected",
        url: sentryUrl,
        futureResponseFact: true,
      }),
    ).toEqual({ kind: "connected" });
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

  it("starts a Slack person link with an empty strict body and the exact Slack origin", () => {
    expect(slackPersonLinkStartBodySchema.parse({})).toEqual({});
    for (const body of [
      { actionSnapshot },
      { provider: "slack" },
      { environmentId: "environment-1" },
      { credentials: { token: "secret" } },
    ]) {
      expect(slackPersonLinkStartBodySchema.safeParse(body).success).toBe(
        false,
      );
    }

    const slackUrl = "https://slack.com/openid/connect/authorize";
    expect(slackPersonLinkStartResponseSchema.parse({ url: slackUrl })).toEqual(
      { url: slackUrl },
    );
    for (const url of [
      "https://sentry.io/oauth/authorize",
      "https://slack.com.attacker.example/openid/connect/authorize",
      "http://slack.com/openid/connect/authorize",
    ]) {
      expect(
        slackPersonLinkStartResponseSchema.safeParse({ url }).success,
      ).toBe(false);
      expect(
        slackPersonLinkStartResponseReaderSchema.safeParse({ url }).success,
      ).toBe(false);
    }
    expect(
      slackPersonLinkStartResponseSchema.safeParse({
        url: slackUrl,
        futureResponseFact: true,
      }).success,
    ).toBe(false);
    expect(
      slackPersonLinkStartResponseReaderSchema.parse({
        url: slackUrl,
        futureResponseFact: true,
      }),
    ).toEqual({ url: slackUrl });
  });

  it("accepts only a strict state and code for the Slack person-link callback", () => {
    const body = { state: STATE, code: "authorization-code" };
    expect(slackPersonLinkCallbackBodySchema.parse(body)).toEqual(body);
    for (const invalidBody of [
      { code: body.code },
      { state: STATE },
      { ...body, state: "short" },
      { ...body, code: "" },
      { ...body, code: "c".repeat(4_097) },
      { ...body, installationId: "install-123" },
      { ...body, accessToken: "secret" },
    ]) {
      expect(
        slackPersonLinkCallbackBodySchema.safeParse(invalidBody).success,
      ).toBe(false);
    }
  });

  it("returns only a closed target from the Slack person-link callback and strips additive fields recursively", () => {
    for (const target of [
      { kind: "personal" },
      { kind: "team", teamSlug: "engineering" },
    ] as const) {
      expect(slackPersonLinkCallbackResponseSchema.parse({ target })).toEqual({
        target,
      });
    }
    for (const response of [
      {},
      { target: { kind: "personal", teamSlug: "unexpected" } },
      { target: { kind: "team" } },
      { target: { kind: "team", teamSlug: "" } },
      { target: { kind: "organization", teamSlug: "engineering" } },
      { target: { kind: "personal" }, installKey: "slack:install:opaque" },
      { target: { kind: "personal" }, credentials: { token: "secret" } },
    ]) {
      expect(
        slackPersonLinkCallbackResponseSchema.safeParse(response).success,
      ).toBe(false);
    }

    const additive = {
      futureResponseFact: true,
      target: {
        kind: "team",
        teamSlug: "engineering",
        futureTargetFact: true,
      },
    };
    expect(slackPersonLinkCallbackResponseReaderSchema.parse(additive)).toEqual(
      { target: { kind: "team", teamSlug: "engineering" } },
    );
    expect(
      slackPersonLinkCallbackResponseSchema.safeParse(additive).success,
    ).toBe(false);
    expect(
      slackPersonLinkCallbackResponseReaderSchema.safeParse({
        target: { kind: "organization", teamSlug: "engineering" },
      }).success,
    ).toBe(false);
  });

  it("keeps direct disconnect request and response contracts closed", () => {
    expect(
      connectorServiceDisconnectBodySchema.parse({ actionSnapshot }),
    ).toEqual({ actionSnapshot });
    for (const body of [{}, { provider: "sentry", actionSnapshot }]) {
      expect(connectorServiceDisconnectBodySchema.safeParse(body).success).toBe(
        false,
      );
    }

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

  describe("Sentry uninstall URL on a disconnect response", () => {
    const uninstallUrl =
      "https://sentry.io/settings/example-org/sentry-apps/traycer-app/";
    const invalidUrls = [
      "http://sentry.io/settings/example-org/sentry-apps/traycer-app/",
      "https://sentry.io.attacker.example/settings/example-org/sentry-apps/traycer-app/",
      "https://us.sentry.io/settings/example-org/sentry-apps/traycer-app/",
      "https://example.com/settings/example-org/sentry-apps/traycer-app/",
      "https://user:password@sentry.io/settings/example-org/sentry-apps/traycer-app/",
      "https://sentry.io:8443/settings/example-org/sentry-apps/traycer-app/",
      "https://sentry.io/settings/example-org/sentry-apps/traycer-app/?next=1",
      "https://sentry.io/settings/example-org/sentry-apps/traycer-app/#section",
      "https://sentry.io/settings/example-org/sentry-apps/traycer-app",
      "https://sentry.io/settings/example-org/sentry-apps/traycer-app//",
      "https://sentry.io/settings/example-org/sentry-apps/traycer-app/extra/",
      "https://sentry.io/settings/example-org/integrations/traycer-app/",
      "https://sentry.io/settings//sentry-apps/traycer-app/",
      "https://sentry.io/settings/example-org/sentry-apps//",
      "https://sentry.io/settings/Example-Org/sentry-apps/traycer-app/",
      "https://sentry.io/settings/-example-org/sentry-apps/traycer-app/",
      "https://sentry.io/settings/example/org/sentry-apps/traycer-app/",
      "https://sentry.io/settings/example.org/sentry-apps/traycer-app/",
      `https://sentry.io/settings/${"o".repeat(51)}/sentry-apps/traycer-app/`,
      "https://sentry.io/settings/example-org/sentry-apps/Traycer-App/",
      "https://sentry.io/settings/example-org/sentry-apps/traycer.app/",
      `https://sentry.io/settings/example-org/sentry-apps/${"a".repeat(65)}/`,
      "",
    ];

    it("accepts an exact Sentry uninstall URL, its length limits, and its absence", () => {
      const boundary = `https://sentry.io/settings/${"o".repeat(50)}/sentry-apps/${"a".repeat(64)}/`;
      for (const schema of [
        connectorServiceDisconnectResponseSchema,
        connectorServiceDisconnectResponseReaderSchema,
      ]) {
        for (const sentryUninstallUrl of [uninstallUrl, boundary]) {
          expect(
            schema.parse({ status: "disconnected", sentryUninstallUrl }),
          ).toEqual({ status: "disconnected", sentryUninstallUrl });
        }
        expect(schema.parse({ status: "disconnected" })).toEqual({
          status: "disconnected",
        });
      }
    });

    it("rejects a malformed uninstall URL in the serializer", () => {
      for (const sentryUninstallUrl of [
        ...invalidUrls,
        123,
        null,
        { href: uninstallUrl },
        [uninstallUrl],
      ]) {
        expect(
          connectorServiceDisconnectResponseSchema.safeParse({
            status: "disconnected",
            sentryUninstallUrl,
          }).success,
        ).toBe(false);
      }
    });

    it("drops a malformed uninstall URL in the reader without failing a successful disconnect", () => {
      for (const sentryUninstallUrl of [
        ...invalidUrls,
        123,
        null,
        { href: uninstallUrl },
        [uninstallUrl],
      ]) {
        const parsed = connectorServiceDisconnectResponseReaderSchema.parse({
          status: "disconnected",
          sentryUninstallUrl,
        });
        expect(parsed).toStrictEqual({ status: "disconnected" });
        expect(Object.hasOwn(parsed, "sentryUninstallUrl")).toBe(false);
      }
      expect(
        connectorServiceDisconnectResponseReaderSchema.safeParse({
          status: "connected",
          sentryUninstallUrl: uninstallUrl,
        }).success,
      ).toBe(false);
    });

    it("keeps the serializer strict and strips additive fields beside the uninstall URL", () => {
      const response = {
        status: "disconnected",
        sentryUninstallUrl: uninstallUrl,
      } as const;
      expect(
        connectorServiceDisconnectResponseSchema.safeParse({
          ...response,
          futureResponseFact: true,
        }).success,
      ).toBe(false);
      expect(
        connectorServiceDisconnectResponseReaderSchema.parse({
          ...response,
          futureResponseFact: true,
        }),
      ).toEqual(response);
    });
  });
});
