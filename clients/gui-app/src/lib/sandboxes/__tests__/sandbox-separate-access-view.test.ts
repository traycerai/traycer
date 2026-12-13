import { describe, expect, it } from "vitest";
import {
  sandboxGrantsSummarySchema,
  type SandboxGrantsSummary,
} from "@traycer/protocol/host/sandbox-secrets";
import {
  azureAccessViews,
  snowflakeConnectionViews,
  snowflakeRefusalLine,
  snowflakeSessionLine,
} from "../sandbox-separate-access-view";

const SESSION = { loginName: "SYNTH", expiresAt: 1_700_000_900_000 };

function grant(protocol: string, routes: readonly unknown[]): unknown {
  return {
    secretName: "SYNTH_SECRET",
    kind: "password",
    protocol,
    source: "approved",
    connectorName: null,
    rotation: null,
    routes,
  };
}

function summary(input: {
  readonly capabilities: readonly string[];
  readonly grants: readonly unknown[];
  readonly independentAccess: readonly unknown[];
}): SandboxGrantsSummary {
  return sandboxGrantsSummarySchema.parse({
    version: 1,
    github: null,
    ...input,
  });
}

const SNOWFLAKE_ROUTES = [
  {
    route: "route-1",
    destination: "acme.snowflakecomputing.com",
    snowflakeSession: SESSION,
  },
];
const WITH_CAPABILITY = ["snowflake_browser_session"];

describe("snowflakeConnectionViews", () => {
  it("is empty without the capability, including from an older broker's summary", () => {
    expect(
      snowflakeConnectionViews(
        summary({
          capabilities: [],
          grants: [grant("snowflake", SNOWFLAKE_ROUTES)],
          independentAccess: [],
        }),
      ),
    ).toEqual([]);
    expect(
      snowflakeConnectionViews(
        sandboxGrantsSummarySchema.parse({ version: 1, grants: [] }),
      ),
    ).toEqual([]);
  });

  it("lists only snowflake grants, each route once, with its session", () => {
    const views = snowflakeConnectionViews(
      summary({
        capabilities: WITH_CAPABILITY,
        grants: [
          grant("snowflake", SNOWFLAKE_ROUTES),
          grant("snowflake", SNOWFLAKE_ROUTES),
          grant("mysql", [
            { route: "route-2", destination: "db.example.test" },
          ]),
          grant("snowflake", [
            { route: "route-3", destination: "other.snowflakecomputing.com" },
          ]),
        ],
        independentAccess: [],
      }),
    );

    expect(views).toEqual([
      {
        route: "route-1",
        accountHost: "acme.snowflakecomputing.com",
        session: SESSION,
      },
      {
        route: "route-3",
        accountHost: "other.snowflakecomputing.com",
        session: null,
      },
    ]);
  });
});

describe("snowflakeSessionLine", () => {
  const formatTime = (epochMs: number): string => `t${epochMs}`;

  it("names the login when there is one", () => {
    expect(snowflakeSessionLine(SESSION, formatTime)).toBe(
      "Separate session open until t1700000900000, signed in as SYNTH.",
    );
  });

  it("omits the login when there is none", () => {
    expect(
      snowflakeSessionLine({ loginName: null, expiresAt: 5 }, formatTime),
    ).toBe("Separate session open until t5.");
  });
});

describe("snowflakeRefusalLine", () => {
  it.each([
    [
      "forbidden",
      "Only someone who can change this sandbox can approve a separate session.",
    ],
    [
      "snowflake_sign_in_refused",
      "Snowflake didn't accept the sign-in. Nothing was approved.",
    ],
    [
      "snowflake_authorization_expired",
      "The sign-in took too long. Nothing was approved; try again.",
    ],
    ["broker_unavailable", "Traycer couldn't reach the connection. Try again."],
  ])("says what %s means", (code, line) => {
    expect(snowflakeRefusalLine(code)).toBe(line);
  });

  it("falls back to a generic line for an unknown code, including an inherited property name", () => {
    expect(snowflakeRefusalLine("something_new")).toBe(
      "Couldn't approve the separate session.",
    );
    expect(snowflakeRefusalLine("toString")).toBe(
      "Couldn't approve the separate session.",
    );
  });
});

describe("azureAccessViews", () => {
  function access(
    id: string,
    kind: string,
    destination: string | null,
  ): unknown {
    return {
      id,
      access: kind,
      destination,
      account: null,
      approvedAt: 1_700_000_000_000,
    };
  }

  it("labels each Azure access by account and service, account alone, or a generic name", () => {
    const views = azureAccessViews(
      summary({
        capabilities: [],
        grants: [],
        independentAccess: [
          access("a1", "azure_independent", "store.blob.core.windows.net"),
          access("a2", "azure_independent", "store"),
          access("a3", "azure_independent", null),
          access("a4", "something_else", "x.blob.core.windows.net"),
        ],
      }),
    );

    expect(views).toEqual([
      { id: "a1", label: "store · blob" },
      { id: "a2", label: "store" },
      { id: "a3", label: "Azure storage" },
    ]);
  });
});
