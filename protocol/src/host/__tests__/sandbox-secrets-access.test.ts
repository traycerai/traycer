import { describe, expect, it } from "vitest";
import { formatHostNotificationPresentation } from "@traycer/protocol/host/notifications/presentation";
import { hostNotificationEntrySchemaV23 } from "@traycer/protocol/host/notifications/contracts";
import {
  sandboxGrantsSummarySchema,
  snowflakeSessionAuthorizeBodySchema,
} from "../sandbox-secrets";

const OLD_SUMMARY = {
  version: 3,
  grants: [
    {
      secretName: "DB_PASSWORD",
      kind: "password",
      protocol: "snowflake",
      source: "approved",
      connectorName: null,
      rotation: null,
      routes: [
        { route: "route-1", destination: "acme.snowflakecomputing.com" },
      ],
    },
  ],
  github: null,
};

describe("sandboxGrantsSummarySchema", () => {
  it("defaults what an older broker's summary leaves out", () => {
    const parsed = sandboxGrantsSummarySchema.parse(OLD_SUMMARY);

    expect(parsed.capabilities).toEqual([]);
    expect(parsed.independentAccess).toEqual([]);
    expect(parsed.grants[0].routes[0].snowflakeSession).toBeNull();
  });

  it("round-trips a full summary", () => {
    const full = {
      ...OLD_SUMMARY,
      capabilities: ["snowflake_browser_session"],
      independentAccess: [
        {
          id: "acc_1",
          access: "azure_independent",
          destination: "store.blob.core.windows.net",
          account: "store",
          approvedAt: 1_700_000_000_000,
          expiresAt: null,
        },
      ],
      grants: [
        {
          ...OLD_SUMMARY.grants[0],
          routes: [
            {
              route: "route-1",
              destination: "acme.snowflakecomputing.com",
              port: null,
              unready: null,
              snowflakeSession: {
                loginName: "SYNTH",
                expiresAt: 1_700_000_900_000,
              },
            },
          ],
        },
      ],
    };

    expect(sandboxGrantsSummarySchema.parse(full)).toMatchObject(full);
  });
});

describe("snowflakeSessionAuthorizeBodySchema", () => {
  const body = (id: string): unknown => ({
    authorization: {
      id,
      accountHost: "acme.snowflakecomputing.com",
      authorizeUrl: "https://acme.snowflakecomputing.com/oauth/authorize",
      clientId: "client-1",
      expiresAt: 1_700_000_900_000,
    },
  });

  it("accepts an id of 1024 characters and refuses a longer one", () => {
    expect(
      snowflakeSessionAuthorizeBodySchema.safeParse(body("a".repeat(1024)))
        .success,
    ).toBe(true);
    expect(
      snowflakeSessionAuthorizeBodySchema.safeParse(body("a".repeat(1025)))
        .success,
    ).toBe(false);
  });
});

describe("secret.grant.requested presentation", () => {
  const entry = (extra: Readonly<Record<string, unknown>>) =>
    hostNotificationEntrySchemaV23.parse({
      id: "secret-entry-1",
      updatedAt: 1_700_000_000_000,
      readAt: null,
      sourceRef: "request-1",
      epicId: "epic-1",
      chatId: "chat-1",
      kind: "secret.grant.requested",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      payload: {
        kind: "secret_grant_request",
        requestId: "request-1",
        hostId: "host-1",
        secretName: null,
        destination: "store.blob.core.windows.net",
        protocol: null,
        reason: "",
        ...extra,
      },
    });

  it("titles an azure_independent request as Azure access", () => {
    expect(
      formatHostNotificationPresentation(entry({ access: "azure_independent" }))
        .title,
    ).toBe("Azure access requested");
  });

  it("keeps Secret requested without an access", () => {
    expect(formatHostNotificationPresentation(entry({})).title).toBe(
      "Secret requested",
    );
  });
});
