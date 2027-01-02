import { describe, expect, it } from "vitest";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  ConnectorInventory,
  ConnectorScopeChange,
  ConnectorSetupStart,
} from "@traycer/protocol/environment/environment-settings";
import type { StatusRequest } from "@traycer/protocol/environment/environment-operations";
import type { EnvironmentVersion } from "@traycer/protocol/environment/directory";
import { addConnectorHere, setupHeaders } from "../scoped-connector-intent";

const TEAM = { kind: "team" as const, teamId: "team-acme" };
const HOME_ID = "env_00000000000000000000000001";
const DESTINATION_ID = "env_00000000000000000000000002";
const OTHER_ID = "env_00000000000000000000000003";
const PROVIDER = "slack";
const INSTALL_ID = "install-chat";

function target(environmentId: string): EnvironmentVersion {
  return {
    owner: TEAM,
    environmentId,
    generation: "3",
    directoryRevision: "8",
    rosterRevision: "4",
    audienceRevision: "2",
    accessRevision: "9",
  };
}

const DESTINATION = target(DESTINATION_ID);
const OPERATION: StatusRequest = {
  operationId: "scope-op",
  fingerprint: "scope-body",
  actor: {
    personId: "person-editor",
    seatId: "seat-editor",
    actingAs: HOME_ID,
  },
};

function inventory(overrides: Partial<ConnectorInventory>): ConnectorInventory {
  return {
    owner: TEAM,
    directoryRevision: "8",
    environmentId: DESTINATION_ID,
    capabilities: ["shareInto"],
    destinations: [
      { environmentId: HOME_ID, name: "Default", capabilities: ["shareInto"] },
      {
        environmentId: DESTINATION_ID,
        name: "Production",
        capabilities: ["shareInto"],
      },
    ],
    installations: [
      {
        installationId: INSTALL_ID,
        installationGeneration: "2",
        scopeGeneration: "6",
        provider: PROVIDER,
        name: "Chat",
        accountLabel: "Acme Chat",
        originEnvironmentId: HOME_ID,
        capabilities: ["shareFrom"],
        scope: "includingFuture",
        usedIn: [
          {
            environmentId: HOME_ID,
            name: "Default",
            capabilities: ["disconnectHere"],
          },
        ],
        excluded: [
          {
            environmentId: DESTINATION_ID,
            name: "Production",
            capabilities: ["shareInto"],
          },
        ],
        available: false,
      },
    ],
    ...overrides,
  };
}

function change(kind: "restore" | "fixed"): ConnectorScopeChange {
  const base = {
    ...OPERATION,
    owner: TEAM,
    expectedDirectoryRevision: "8",
    installationId: INSTALL_ID,
    installationGeneration: "2",
    scopeGeneration: "6",
  };
  return kind === "restore"
    ? { ...base, kind, target: DESTINATION }
    : { ...base, kind, add: [DESTINATION_ID], remove: [] };
}

describe("scoped connector setup intent", () => {
  it("restores an excluded destination for an unavailable including-future installation", () => {
    expect(
      addConnectorHere(OPERATION, inventory({}), INSTALL_ID, DESTINATION),
    ).toEqual(change("restore"));
  });

  it("adds a destination to a fixed scope when shareFrom and destination shareInto are granted", () => {
    const fixed = inventory({
      installations: inventory({}).installations.map((installation) => ({
        ...installation,
        scope: "fixed",
        excluded: [],
      })),
    });

    expect(addConnectorHere(OPERATION, fixed, INSTALL_ID, DESTINATION)).toEqual(
      change("fixed"),
    );
  });

  it.each([
    [
      "missing installation shareFrom",
      inventory({
        installations: inventory({}).installations.map((row) => ({
          ...row,
          scope: "fixed",
          excluded: [],
          capabilities: [],
        })),
      }),
    ],
    [
      "missing destination shareInto",
      inventory({
        destinations: inventory({}).destinations.map((row) => ({
          ...row,
          capabilities: [],
        })),
      }),
    ],
    [
      "duplicate destination",
      inventory({
        installations: inventory({}).installations.map((row) => ({
          ...row,
          usedIn: [
            ...row.usedIn,
            {
              environmentId: DESTINATION_ID,
              name: "Production",
              capabilities: ["disconnectHere"],
            },
          ],
        })),
      }),
    ],
    [
      "already used destination",
      inventory({
        installations: inventory({}).installations.map((row) => ({
          ...row,
          usedIn: [
            ...row.usedIn,
            {
              environmentId: DESTINATION_ID,
              name: "Production",
              capabilities: ["disconnectHere"],
            },
          ],
          excluded: [],
        })),
      }),
    ],
    [
      "wrong team owner",
      inventory({ owner: { kind: "team", teamId: "other-team" } }),
    ],
    ["wrong current environment", inventory({ environmentId: OTHER_ID })],
    ["wrong directory revision", inventory({ directoryRevision: "9" })],
  ] as const)("refuses %s", (_label, current) => {
    expect(() =>
      addConnectorHere(OPERATION, current, INSTALL_ID, DESTINATION),
    ).toThrow();
  });

  it("attaches the setup token only to same-origin scoped connector start POSTs", async () => {
    const calls: EnvironmentTransportRequest[] = [];
    const cloud: EnvironmentCloud = {
      authnBaseUrl: "https://authn.example.test",
      bearer: { kind: "cloud", getBearerToken: () => "bearer" },
      onOriginSignIn: () => true,
      transport: (request) => {
        calls.push(request);
        return Promise.resolve({ status: 204, text: "" });
      },
    };
    const start: ConnectorSetupStart = {
      operationId: "setup-operation",
      environmentId: DESTINATION_ID,
    };
    const protectedCloud = setupHeaders(cloud, start);
    const own = (path: string, method: "POST" | "GET") =>
      protectedCloud.transport({
        url: `${cloud.authnBaseUrl}${path}`,
        method,
        headers: { "x-existing": "kept" },
        body: null,
        signal: new AbortController().signal,
      });

    await own(
      `/api/v3/environments/${DESTINATION_ID}/connector-returns/${PROVIDER}/prepare`,
      "POST",
    );
    await own(
      `/api/v3/environments/${DESTINATION_ID}/connector-returns/${PROVIDER}/start`,
      "POST",
    );
    await own(`/api/v3/environments/${DESTINATION_ID}/mcp-servers`, "POST");
    await own(
      `/api/v3/environments/${DESTINATION_ID}/mcp-servers/check`,
      "POST",
    );
    await own(
      `/api/v3/environments/${OTHER_ID}/connector-returns/${PROVIDER}/start`,
      "POST",
    );
    await own(
      `/api/v3/environments/${DESTINATION_ID}/connector-returns/${PROVIDER}/start`,
      "GET",
    );
    await own(
      `/api/v3/environments/${DESTINATION_ID}/connector-returns/${PROVIDER}/status`,
      "POST",
    );
    await protectedCloud.transport({
      url:
        "https://other.example.test/api/v3/environments/" +
        DESTINATION_ID +
        "/mcp-servers",
      method: "POST",
      headers: {},
      body: null,
      signal: new AbortController().signal,
    });

    expect(
      calls
        .slice(0, 4)
        .map(({ headers }) => headers["X-Traycer-Connector-Setup"]),
    ).toEqual([
      "setup-operation",
      "setup-operation",
      "setup-operation",
      "setup-operation",
    ]);
    expect(calls[0].headers["x-existing"]).toBe("kept");
    expect(
      calls
        .slice(4)
        .every(
          ({ headers }) => !Object.hasOwn(headers, "X-Traycer-Connector-Setup"),
        ),
    ).toBe(true);
  });
});
