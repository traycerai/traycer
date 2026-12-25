import { describe, expect, it } from "vitest";
import type { SandboxRouteReadiness } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxGitHubAccess,
  SandboxGrant,
  SandboxGrantsSummary,
} from "@traycer/protocol/host/sandbox-secrets";
import {
  SANDBOX_STAND_IN_CLAUSE,
  sandboxGitHubLines,
  sandboxGitHubReadLines,
  sandboxGrantViews,
  sandboxHasBrokeredGrant,
  sandboxRouteAddresses,
} from "@/lib/sandboxes/sandbox-grants-view";

function grant(overrides: Partial<SandboxGrant>): SandboxGrant {
  return {
    secretName: "DB_PASSWORD",
    kind: "password",
    protocol: "postgres",
    source: "approved",
    connectorName: null,
    rotation: null,
    routes: [
      {
        route: "route-1",
        destination: "db.internal",
        port: 5432,
        unready: null,
      },
    ],
    ...overrides,
  };
}

function summary(grants: readonly SandboxGrant[]): SandboxGrantsSummary {
  return { version: 1, grants, github: null };
}

function readiness(
  route: string,
  state: SandboxRouteReadiness["state"],
  code: string | null,
): SandboxRouteReadiness {
  return { route, state, code };
}

describe("sandboxGrantViews", () => {
  it("returns no views for a summary with no grants", () => {
    expect(sandboxGrantViews(summary([]), [])).toEqual([]);
  });

  it("describes a brokered grant and joins its route to the reported readiness", () => {
    const [view] = sandboxGrantViews(summary([grant({})]), [
      readiness("route-1", "ready", null),
    ]);
    expect(view).toEqual({
      secretName: "DB_PASSWORD",
      modeLine: "postgres · brokered",
      via: null,
      source: "approved for this sandbox",
      routes: [
        {
          route: "route-1",
          address: "db.internal:5432",
          readiness: "ready",
          readinessText: "ready",
        },
      ],
      rotation: null,
    });
  });

  it("words a route nothing has used yet as not used yet", () => {
    const [view] = sandboxGrantViews(summary([grant({})]), [
      readiness("route-1", "pending", null),
    ]);
    expect(view.routes[0]).toMatchObject({
      readiness: "pending",
      readinessText: "not used yet",
    });
  });

  it("uses the refusal headline for an unavailable route with a known code", () => {
    const [view] = sandboxGrantViews(summary([grant({})]), [
      readiness("route-1", "unavailable", "grant_missing"),
    ]);
    expect(view.routes[0]).toMatchObject({
      readiness: "unavailable",
      readinessText: "No grant for this destination",
    });
  });

  it("uses the kind's headline for a code with no sentence of its own", () => {
    const [view] = sandboxGrantViews(summary([grant({})]), [
      readiness("route-1", "unavailable", "gateway_unreachable"),
    ]);
    expect(view.routes[0]).toMatchObject({
      readiness: "unavailable",
      readinessText: "Temporary problem",
    });
  });

  it("says unavailable for a refusal with no code or an unknown code", () => {
    const withoutCode = sandboxGrantViews(summary([grant({})]), [
      readiness("route-1", "unavailable", null),
    ]);
    const unknownCode = sandboxGrantViews(summary([grant({})]), [
      readiness("route-1", "unavailable", "from_a_newer_host"),
    ]);
    expect(withoutCode[0].routes[0]).toMatchObject({
      readiness: "unavailable",
      readinessText: "unavailable",
    });
    expect(unknownCode[0].routes[0]).toMatchObject({
      readiness: "unavailable",
      readinessText: "unavailable",
    });
  });

  it("says a route's connector is offline, by name, when the broker says so", () => {
    const [view] = sandboxGrantViews(
      summary([
        grant({
          connectorName: "office-vpc",
          rotation: null,
          routes: [
            {
              route: "route-1",
              destination: "db.internal",
              port: 5432,
              unready: "connector_offline",
            },
          ],
        }),
      ]),
      [],
    );
    expect(view.routes[0]).toEqual({
      route: "route-1",
      address: "db.internal:5432",
      readiness: "unavailable",
      readinessText: "connector office-vpc offline",
    });
  });

  it("puts the broker's word ahead of what the sandbox last reported", () => {
    const offline = grant({
      connectorName: "office-vpc",
      rotation: null,
      routes: [
        {
          route: "route-1",
          destination: "db.internal",
          port: 5432,
          unready: "connector_offline",
        },
      ],
    });
    const [stale] = sandboxGrantViews(summary([offline]), [
      readiness("route-1", "ready", null),
    ]);
    expect(stale.routes[0]).toMatchObject({
      readiness: "unavailable",
      readinessText: "connector office-vpc offline",
    });

    // Cleared at the broker: the same route reads the sandbox's report again.
    const [cleared] = sandboxGrantViews(
      summary([
        grant({
          connectorName: "office-vpc",
          rotation: null,
          routes: [
            {
              route: "route-1",
              destination: "db.internal",
              port: 5432,
              unready: null,
            },
          ],
        }),
      ]),
      [readiness("route-1", "ready", null)],
    );
    expect(cleared.routes[0]).toMatchObject({
      readiness: "ready",
      readinessText: "ready",
    });
  });

  it("shows an unready route without a connector name, or with a reason it does not know, as unusable", () => {
    const [unnamed] = sandboxGrantViews(
      summary([
        grant({
          routes: [
            {
              route: "route-1",
              destination: "db.internal",
              port: 5432,
              unready: "connector_offline",
            },
          ],
        }),
      ]),
      [],
    );
    expect(unnamed.routes[0]).toMatchObject({
      readiness: "unavailable",
      readinessText: "connector offline",
    });

    const [unknown] = sandboxGrantViews(
      summary([
        grant({
          connectorName: "office-vpc",
          rotation: null,
          routes: [
            {
              route: "route-1",
              destination: "db.internal",
              port: 5432,
              unready: "future_reason",
            },
          ],
        }),
      ]),
      [readiness("route-1", "ready", null)],
    );
    expect(unknown.routes[0]).toMatchObject({
      readiness: "unavailable",
      readinessText: "unavailable",
    });
  });

  it("shows no state for a route the sandbox has not reported", () => {
    const [view] = sandboxGrantViews(summary([grant({})]), [
      readiness("another-route", "ready", null),
    ]);
    expect(view.routes[0]).toEqual({
      route: "route-1",
      address: "db.internal:5432",
      readiness: null,
      readinessText: null,
    });
  });

  it("shows no state for any route when the sandbox reports no routes at all", () => {
    const [view] = sandboxGrantViews(
      summary([
        grant({
          routes: [
            {
              route: "route-1",
              destination: "db.internal",
              port: 5432,
              unready: null,
            },
            {
              route: "route-2",
              destination: "cache.internal",
              port: null,
              unready: null,
            },
          ],
        }),
      ]),
      null,
    );
    expect(view.routes.map((route) => route.readiness)).toEqual([null, null]);
    expect(view.routes.map((route) => route.readinessText)).toEqual([
      null,
      null,
    ]);
  });

  it("names a route without a port by its bare destination", () => {
    const [view] = sandboxGrantViews(
      summary([
        grant({
          routes: [
            {
              route: "route-2",
              destination: "api.example.com",
              port: null,
              unready: null,
            },
          ],
        }),
      ]),
      null,
    );
    expect(view.routes[0].address).toBe("api.example.com");
  });

  it("carries the connector name as a via line", () => {
    const [view] = sandboxGrantViews(
      summary([grant({ connectorName: "office-vpc" })]),
      null,
    );
    expect(view.via).toBe("through connector office-vpc");
  });

  it("drops the protocol from the mode line when there is none", () => {
    const [view] = sandboxGrantViews(summary([grant({ protocol: "" })]), null);
    expect(view.modeLine).toBe("brokered");
  });

  it.each([
    ["default", "granted to every sandbox"],
    ["inherited", "inherited from the sandbox that created this one"],
    ["approved", "approved for this sandbox"],
  ])("words the %s source", (source, words) => {
    const [view] = sandboxGrantViews(summary([grant({ source })]), null);
    expect(view.source).toBe(words);
  });

  it("gives a source this build has no word for as null", () => {
    const [view] = sandboxGrantViews(
      summary([grant({ source: "delegated" })]),
      null,
    );
    expect(view.source).toBeNull();
    const [inherited] = sandboxGrantViews(
      summary([grant({ source: "toString" })]),
      null,
    );
    expect(inherited.source).toBeNull();
  });

  it("joins each grant's routes independently and keeps grant order", () => {
    const views = sandboxGrantViews(
      summary([
        grant({ secretName: "A" }),
        grant({
          secretName: "B",
          routes: [
            {
              route: "route-2",
              destination: "cache.internal",
              port: 6379,
              unready: null,
            },
          ],
        }),
      ]),
      [
        readiness("route-1", "pending", null),
        readiness("route-2", "ready", null),
      ],
    );
    expect(views.map((view) => view.secretName)).toEqual(["A", "B"]);
    expect(views[0].routes[0].readiness).toBe("pending");
    expect(views[1].routes[0].readiness).toBe("ready");
  });
});

describe("a grant's rotation", () => {
  it("carries the rotation line, null when the grant has none", () => {
    const views = sandboxGrantViews(
      summary([
        grant({ secretName: "PLAIN" }),
        grant({
          secretName: "ROTATED",
          rotation: {
            state: "enforced",
            classes: [
              {
                workerClass: "postgres",
                status: "acknowledged",
                evidence: [{ kind: "session_closed", count: 3 }],
              },
            ],
          },
        }),
        grant({
          secretName: "OPEN",
          rotation: {
            state: "enforced",
            classes: [
              {
                workerClass: "postgres",
                status: "acknowledged",
                evidence: [{ kind: "session_closed", count: 0 }],
              },
            ],
          },
        }),
      ]),
      [],
    );
    expect(views.map((view) => view.rotation)).toEqual([
      null,
      {
        tone: "success",
        text: "New value enforced: postgres, 3 sessions closed.",
      },
      { tone: "muted", text: "New value accepted, closing old sessions." },
    ]);
  });
});

describe("the stand-in clause", () => {
  it("applies to any grant, routes or not: every grant is brokered", () => {
    expect(
      sandboxHasBrokeredGrant(summary([grant({ routes: [] }), grant({})])),
    ).toBe(true);
  });

  it("does not apply when the sandbox holds no grant", () => {
    expect(sandboxHasBrokeredGrant(summary([]))).toBe(false);
  });

  it("says a stand-in is seen and the real value is attached on the way out", () => {
    expect(SANDBOX_STAND_IN_CLAUSE).toContain("stand-in");
    expect(SANDBOX_STAND_IN_CLAUSE).toContain(
      "the real value is attached as a request leaves the sandbox",
    );
  });
});

describe("sandboxRouteAddresses", () => {
  it("is empty without a summary", () => {
    expect(sandboxRouteAddresses(null).size).toBe(0);
  });

  it("maps every route id across every grant to its address", () => {
    const addresses = sandboxRouteAddresses(
      summary([
        grant({}),
        grant({
          routes: [
            {
              route: "route-2",
              destination: "api.example.com",
              port: null,
              unready: null,
            },
            {
              route: "route-3",
              destination: "cache.internal",
              port: 6379,
              unready: null,
            },
          ],
        }),
        grant({ routes: [] }),
      ]),
    );
    expect([...addresses.entries()]).toEqual([
      ["route-1", "db.internal:5432"],
      ["route-2", "api.example.com"],
      ["route-3", "cache.internal:6379"],
    ]);
  });
});

describe("sandboxGitHubLines", () => {
  function reach(
    value: SandboxGitHubAccess["reach"],
    linked: boolean,
    installations: SandboxGitHubAccess["installations"],
  ): SandboxGitHubAccess {
    return { reach: value, linked, installations };
  }

  const PRIVATE_REPO = {
    account: "traycerai",
    repositorySelection: "selected",
    repositories: ["traycerai/private"],
  };

  it("returns no lines for a host that reports no reach, whether or not it is linked", () => {
    for (const linked of [true, false]) {
      expect(
        sandboxGitHubLines(reach(undefined, linked, [PRIVATE_REPO])),
      ).toEqual([]);
    }
  });

  it.each([
    ["unknown", "Couldn't check GitHub access."],
    ["no_grant", "No GitHub grant on this sandbox"],
  ] as const)(
    "says %s without naming a repository, even when installations and a link are present",
    (value, line) => {
      expect(sandboxGitHubLines(reach(value, true, [PRIVATE_REPO]))).toEqual([
        line,
      ]);
    },
  );

  it("says no repositories are available when reach is available and the set is empty", () => {
    expect(sandboxGitHubLines(reach("available", false, []))).toEqual([
      "No GitHub repositories are available.",
    ]);
  });

  it("lists the full owner/repository names of an available installation", () => {
    expect(
      sandboxGitHubLines(
        reach("available", true, [
          {
            account: "traycerai",
            repositorySelection: "selected",
            repositories: ["traycerai/traycer", "traycerai/docs"],
          },
        ]),
      ),
    ).toEqual(["GitHub: traycerai: traycerai/traycer, traycerai/docs"]);
  });

  it("gives one line per account in order, marking one whose repository list is missing or empty", () => {
    expect(
      sandboxGitHubLines(
        reach("available", true, [
          { account: "traycerai", repositorySelection: "all" },
          {
            account: "alice",
            repositorySelection: "selected",
            repositories: [],
          },
          {
            account: "bob",
            repositorySelection: "selected",
            repositories: ["bob/site"],
          },
        ]),
      ),
    ).toEqual([
      "traycerai · Repository list unavailable",
      "alice · No repositories",
      "GitHub: bob: bob/site",
    ]);
  });

  it("gives an account with no repositories its own line", () => {
    expect(
      sandboxGitHubLines(
        reach("available", true, [
          {
            account: "alice",
            repositorySelection: "selected",
            repositories: [],
          },
        ]),
      ),
    ).toEqual(["alice · No repositories"]);
  });
});

describe("sandboxGitHubReadLines", () => {
  const AVAILABLE: SandboxGitHubAccess = {
    reach: "available",
    linked: true,
    installations: [
      {
        account: "traycerai",
        repositorySelection: "selected",
        repositories: ["traycerai/traycer"],
      },
      {
        account: "alice",
        repositorySelection: "selected",
        repositories: [],
      },
    ],
  };

  it("returns the account lines of a current read", () => {
    expect(sandboxGitHubReadLines(AVAILABLE, false, false)).toEqual([
      "GitHub: traycerai: traycerai/traycer",
      "alice · No repositories",
    ]);
  });

  it("returns the one unknown line when the read failed, whatever the earlier read named", () => {
    expect(sandboxGitHubReadLines(AVAILABLE, true, false)).toEqual([
      "Couldn't check GitHub access.",
    ]);
  });

  it.each([
    ["no read", null, false, false],
    ["a host with no reach", { linked: true, installations: [] }, false, false],
    ["a paused read", AVAILABLE, false, true],
    ["a paused failed read", AVAILABLE, true, true],
  ] as const)("returns no lines for %s", (_case, github, failed, paused) => {
    expect(sandboxGitHubReadLines(github, failed, paused)).toEqual([]);
  });
});
