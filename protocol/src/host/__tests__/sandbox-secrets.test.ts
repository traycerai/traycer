import { describe, expect, it } from "vitest";
import {
  sandboxGrantRouteSchema,
  SANDBOX_ROUTE_UNREADY_CONNECTOR_OFFLINE,
  sandboxGrantSchema,
  sandboxGrantsSummarySchema,
} from "@traycer/protocol/host/sandbox-secrets";

const ROUTE = {
  route: "route-1",
  destination: "db.example.com",
  port: 3306,
  unready: null,
};

const BROKERED_GRANT = {
  secretName: "DB_PASSWORD",
  kind: "password",
  protocol: "mysql",
  source: "approved",
  connectorName: "office-vpn",
  rotation: null,
  routes: [ROUTE],
};

/** A kind this build has no word for: read tolerantly, routes as the broker sent them. */
const UNKNOWN_KIND_GRANT = {
  secretName: "STRIPE_KEY",
  kind: "a-kind-this-build-does-not-know",
  protocol: "https",
  source: "default",
  connectorName: null,
  rotation: null,
  routes: [],
};

const SUMMARY = {
  version: 7,
  grants: [BROKERED_GRANT, UNKNOWN_KIND_GRANT],
  github: {
    linked: true,
    installations: [
      { account: "traycerai", repositorySelection: "selected" },
      { account: "someone", repositorySelection: "all" },
    ],
  },
};

const CURRENT_GITHUB_ACCESS = {
  reach: "available",
  linked: true,
  installations: [
    {
      account: "traycerai",
      repositorySelection: "selected",
      repositories: ["traycerai/alpha", "traycerai/beta"],
    },
  ],
} as const;

describe("sandboxGrantsSummarySchema", () => {
  it("parses the full shape the broker answers with", () => {
    const parsed = sandboxGrantsSummarySchema.parse(SUMMARY);
    expect(parsed).toEqual(SUMMARY);
  });

  it("adds authorized repository names and reach while preserving the released shape", () => {
    const current = sandboxGrantsSummarySchema.parse({
      ...SUMMARY,
      github: CURRENT_GITHUB_ACCESS,
    });
    expect(current.github).toEqual(CURRENT_GITHUB_ACCESS);
  });

  it("falls back to unknown reach for a future value and keeps the rest of the summary", () => {
    const parsed = sandboxGrantsSummarySchema.parse({
      ...SUMMARY,
      github: { ...CURRENT_GITHUB_ACCESS, reach: "future_reach" },
    });

    expect(parsed).toMatchObject({
      version: SUMMARY.version,
      grants: SUMMARY.grants,
      github: { ...CURRENT_GITHUB_ACCESS, reach: "unknown" },
    });
  });

  it("parses an empty grant set", () => {
    const parsed = sandboxGrantsSummarySchema.parse({
      version: 0,
      grants: [],
      github: { linked: false, installations: [] },
    });
    expect(parsed.grants).toEqual([]);
    expect(parsed.github).toEqual({ linked: false, installations: [] });
  });

  it("reads a missing github as null", () => {
    const parsed = sandboxGrantsSummarySchema.parse({
      version: SUMMARY.version,
      grants: SUMMARY.grants,
    });
    expect(parsed.github).toBeNull();
    expect(parsed.grants).toHaveLength(2);
  });

  it("reads an explicit null github as null", () => {
    const parsed = sandboxGrantsSummarySchema.parse({
      ...SUMMARY,
      github: null,
    });
    expect(parsed.github).toBeNull();
  });

  it("reads a missing installations list as empty", () => {
    const parsed = sandboxGrantsSummarySchema.parse({
      ...SUMMARY,
      github: { linked: true },
    });
    expect(parsed.github).toEqual({ linked: true, installations: [] });
  });

  it("ignores unknown extra keys at every level", () => {
    const parsed = sandboxGrantsSummarySchema.parse({
      ...SUMMARY,
      futureTopLevel: 1,
      grants: [
        {
          ...BROKERED_GRANT,
          futureGrantField: "x",
          routes: [{ ...ROUTE, futureRouteField: true }],
        },
      ],
      github: {
        linked: true,
        futureGithubField: [],
        installations: [
          {
            account: "traycerai",
            repositorySelection: "all",
            futureInstallationField: 1,
          },
        ],
      },
    });
    expect(parsed).toEqual({
      version: 7,
      grants: [BROKERED_GRANT],
      github: {
        linked: true,
        installations: [{ account: "traycerai", repositorySelection: "all" }],
      },
    });
  });

  it("accepts a source, kind, protocol and repositorySelection it does not know", () => {
    const parsed = sandboxGrantsSummarySchema.parse({
      ...SUMMARY,
      grants: [
        {
          ...BROKERED_GRANT,
          source: "delegated",
          kind: "client_certificate",
          protocol: "rdp",
        },
      ],
      github: {
        linked: true,
        installations: [{ account: "a", repositorySelection: "none" }],
      },
    });
    expect(parsed.grants[0]).toMatchObject({
      source: "delegated",
      kind: "client_certificate",
      protocol: "rdp",
    });
    expect(parsed.github?.installations[0].repositorySelection).toBe("none");
  });

  it("keeps a kind this build has no word for as the broker sent it", () => {
    const parsed = sandboxGrantsSummarySchema.parse(SUMMARY);
    expect(parsed.grants.map((grant) => grant.kind)).toEqual([
      "password",
      "a-kind-this-build-does-not-know",
    ]);
  });

  it("rejects a summary without a grants list", () => {
    expect(
      sandboxGrantsSummarySchema.safeParse({
        version: SUMMARY.version,
        github: SUMMARY.github,
      }).success,
    ).toBe(false);
  });

  it("rejects a summary without a version", () => {
    expect(
      sandboxGrantsSummarySchema.safeParse({
        grants: SUMMARY.grants,
        github: SUMMARY.github,
      }).success,
    ).toBe(false);
  });

  it("rejects a non-numeric version", () => {
    expect(
      sandboxGrantsSummarySchema.safeParse({ ...SUMMARY, version: "7" })
        .success,
    ).toBe(false);
  });

  it("rejects a github block without the linked flag", () => {
    expect(
      sandboxGrantsSummarySchema.safeParse({
        ...SUMMARY,
        github: { installations: [] },
      }).success,
    ).toBe(false);
  });

  it("rejects a non-object body", () => {
    expect(sandboxGrantsSummarySchema.safeParse(null).success).toBe(false);
    expect(sandboxGrantsSummarySchema.safeParse("grants").success).toBe(false);
    expect(sandboxGrantsSummarySchema.safeParse([]).success).toBe(false);
  });
});

describe("sandboxGrantSchema", () => {
  it("defaults a missing connectorName to null and missing routes to empty", () => {
    const parsed = sandboxGrantSchema.parse({
      secretName: "TOKEN",
      kind: "token",
      protocol: "https",
      source: "inherited",
    });
    expect(parsed.connectorName).toBeNull();
    expect(parsed.routes).toEqual([]);
  });

  it("rejects an empty secretName", () => {
    expect(
      sandboxGrantSchema.safeParse({ ...BROKERED_GRANT, secretName: "" })
        .success,
    ).toBe(false);
  });

  it("rejects a grant missing kind", () => {
    const { kind: _kind, ...rest } = BROKERED_GRANT;
    expect(sandboxGrantSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects a grant missing protocol", () => {
    const { protocol: _protocol, ...rest } = BROKERED_GRANT;
    expect(sandboxGrantSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects a grant missing source", () => {
    const { source: _source, ...rest } = BROKERED_GRANT;
    expect(sandboxGrantSchema.safeParse(rest).success).toBe(false);
  });
});

describe("sandboxGrantRouteSchema", () => {
  it("defaults a missing port to null and accepts an explicit null", () => {
    expect(
      sandboxGrantRouteSchema.parse({ route: "r", destination: "d" }).port,
    ).toBeNull();
    expect(
      sandboxGrantRouteSchema.parse({
        route: "r",
        destination: "d",
        port: null,
      }).port,
    ).toBeNull();
  });

  it("defaults a missing unready to null, and keeps the broker's word when it sends one", () => {
    expect(
      sandboxGrantRouteSchema.parse({ route: "r", destination: "d" }).unready,
    ).toBeNull();
    expect(
      sandboxGrantRouteSchema.parse({
        ...ROUTE,
        unready: SANDBOX_ROUTE_UNREADY_CONNECTOR_OFFLINE,
      }).unready,
    ).toBe("connector_offline");
    // A reason a newer broker names still parses: the route is shown as one
    // that cannot be used, not dropped with the whole summary.
    expect(
      sandboxGrantRouteSchema.parse({ ...ROUTE, unready: "future_reason" })
        .unready,
    ).toBe("future_reason");
    expect(
      sandboxGrantRouteSchema.safeParse({ ...ROUTE, unready: "" }).success,
    ).toBe(false);
  });

  it("rejects an empty route or destination", () => {
    expect(
      sandboxGrantRouteSchema.safeParse({ ...ROUTE, route: "" }).success,
    ).toBe(false);
    expect(
      sandboxGrantRouteSchema.safeParse({ ...ROUTE, destination: "" }).success,
    ).toBe(false);
  });

  it.each([0, -1, 1.5, "3306"])("rejects the port %s", (port) => {
    expect(sandboxGrantRouteSchema.safeParse({ ...ROUTE, port }).success).toBe(
      false,
    );
  });
});
