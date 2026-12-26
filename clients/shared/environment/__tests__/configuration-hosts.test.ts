import { describe, expect, it } from "vitest";
import { readEnvironmentHostInventory } from "../environment-host-inventory";
import {
  readConfigurationHistory,
  readConfigurationHostList,
  readConfigurationHostSummaries,
  readHostVariables,
} from "../configuration-hosts";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentTransportAnswer,
} from "../environment-cloud";

const ENVIRONMENT_ID = "env-personal";
const A = { hostId: "host-a", hostName: "Studio Mac" } as const;
const C = { hostId: "host-c", hostName: "Garage PC" } as const;
const SANDBOX = { hostId: "sandbox-s", hostName: "Build sandbox" } as const;

function hostRow(
  host: { readonly hostId: string; readonly hostName: string },
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...host,
    hostKind: "personal",
    reportedAt: 1_700_000_000_000,
    online: true,
    purgePending: false,
    items: [],
    ...extra,
  };
}

function authnAnswering(
  route: string,
  answer: EnvironmentTransportAnswer,
): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "test-bearer" },
    onOriginSignIn: () => true,
    transport: ({ url }) => {
      if (
        new URL(url).pathname.endsWith(
          `/environments/${ENVIRONMENT_ID}/${route}`,
        )
      ) {
        return Promise.resolve(answer);
      }
      return Promise.reject(new Error("Unexpected environment read"));
    },
  };
}

const authnHosts = (answer: EnvironmentTransportAnswer): EnvironmentCloud =>
  authnAnswering("hosts", answer);

function historyOf(
  hostStates: readonly { hostId: string; hostName: string }[],
) {
  return {
    entries: [],
    readerScope: "full" as const,
    hostStates: hostStates.map((host) => ({
      state: "applied",
      reason: null,
      at: 1_700_000_000_000,
      lastReportedAt: 1_700_000_000_000,
      ...host,
    })),
  };
}

const idsOf = (rows: readonly { readonly hostId: string }[]): string[] =>
  rows.map((row) => row.hostId);

it("requests summaries without application reports and scopes variable names to the selected host", async () => {
  const requests: string[] = [];
  const cloud: EnvironmentCloud = {
    ...authnHosts({ status: 404, text: "{}" }),
    transport: async ({ url }) => {
      const query = new URL(url).searchParams;
      const view = query.get("view");
      requests.push(`${view}:${query.get("hostId") ?? ""}`);
      const body =
        view === "summary"
          ? {
              latestAvailableVersion: "2.1",
              summaries: [
                {
                  ...A,
                  hostKind: "personal",
                  reportedAt: null,
                  online: true,
                  hasLocalRow: false,
                },
              ],
            }
          : {
              host: {
                hostId: A.hostId,
                kind: "personal",
                hasLocalRow: false,
                variableNames: ["HOME"],
              },
            };
      return { status: 200, text: JSON.stringify(body) };
    },
  };
  const result = await readConfigurationHostSummaries(
    cloud,
    ENVIRONMENT_ID,
    "listed",
  );
  expect(result.hosts).toEqual([
    {
      hostId: A.hostId,
      hostLabel: A.hostName,
      hostPlatform: null,
      enrolledByUserId: null,
      kind: "personal",
      boundAt: null,
      reachable: true,
      lastReportedAt: null,
      hasLocalRow: false,
      appVersion: null,
      desiredVersion: null,
      updatePolicy: "manual",
      updatesExternallyManaged: false,
      sandboxState: null,
      overrideCount: 0,
      latestAvailableVersion: "2.1",
    },
  ]);
  expect(
    (await readHostVariables(cloud, ENVIRONMENT_ID, A.hostId))?.variableNames,
  ).toEqual(["HOME"]);
  expect(await readHostVariables(cloud, ENVIRONMENT_ID, C.hostId)).toBeNull();
  expect(requests).toEqual([
    "summary:",
    "variables:host-a",
    "variables:host-c",
  ]);
});

it.each([
  {
    sent: { set: "set-1", missing: [{ secretId: "s1", code: "too_large" }] },
    read: { set: "set-1", missing: [{ secretId: "s1", code: "too_large" }] },
  },
  {
    sent: { set: null, missing: [{ secretId: "s1", code: "a_later_code" }] },
    read: { set: null, missing: [{ secretId: "s1", code: null }] },
  },
  { sent: null, read: null },
  { sent: undefined, read: null },
  { sent: { missing: 1 }, read: null },
])("reads the secrets a computer says it lacks: $sent", async (report) => {
  const host = {
    hostId: A.hostId,
    kind: "personal",
    hasLocalRow: false,
    variableNames: ["HOME"],
  };
  const cloud = authnHosts({
    status: 200,
    text: JSON.stringify({ host: { ...host, computerSecrets: report.sent } }),
  });
  expect(await readHostVariables(cloud, ENVIRONMENT_ID, A.hostId)).toEqual({
    ...host,
    computerSecrets: report.read,
  });
});

it("reads the same compact defaults for fleet controls", async () => {
  const cloud = authnHosts({
    status: 200,
    text: JSON.stringify({
      summaries: [
        {
          ...SANDBOX,
          hostKind: "sandbox",
          online: false,
          reportedAt: null,
          sandboxState: "suspended",
          overrideCount: 2,
        },
      ],
      latestAvailableVersion: "2.0",
    }),
  });
  expect(await readEnvironmentHostInventory(cloud, ENVIRONMENT_ID)).toEqual([
    {
      hostId: SANDBOX.hostId,
      appVersion: null,
      desiredVersion: null,
      updatePolicy: "manual",
      updatesExternallyManaged: false,
      sandboxState: "suspended",
      overrideCount: 2,
      latestAvailableVersion: "2.0",
    },
  ]);
});

it("reads older servers without leaking other hosts' reports into the selection", async () => {
  const item = { kind: "variable", status: "applied", code: "ok" };
  const cloud = authnHosts({
    status: 200,
    text: JSON.stringify({
      hosts: [
        hostRow(A, { items: [{ ...item, key: "A" }] }),
        hostRow(C, { items: [{ ...item, key: "C" }] }),
        hostRow(SANDBOX, { purgePending: true }),
      ],
    }),
  });
  const { hosts } = await readConfigurationHostSummaries(
    cloud,
    ENVIRONMENT_ID,
    "listed",
  );
  expect(idsOf(hosts)).toEqual([A.hostId, C.hostId]);
  expect(hosts[0]).not.toHaveProperty("applied");
  expect(
    (await readHostVariables(cloud, ENVIRONMENT_ID, C.hostId))?.variableNames,
  ).toEqual(["C"]);
  expect(
    await readHostVariables(cloud, ENVIRONMENT_ID, SANDBOX.hostId),
  ).toBeNull();
});

describe("readConfigurationHostList", () => {
  it("lists every computer and sandbox, whatever remote access authn reports for it", async () => {
    const cloud = authnHosts({
      status: 200,
      text: JSON.stringify({
        hosts: [
          hostRow(A, { remoteAccess: { enabled: true, epoch: 1 } }),
          hostRow(C, { remoteAccess: { enabled: false, epoch: 2 } }),
          hostRow(SANDBOX, { hostKind: "sandbox", remoteAccess: null }),
          hostRow({ hostId: "host-old", hostName: "Old" }, {}),
        ],
      }),
    });

    const answer = await readConfigurationHostList(cloud, ENVIRONMENT_ID);

    expect(idsOf(answer.hosts)).toEqual([
      A.hostId,
      C.hostId,
      SANDBOX.hostId,
      "host-old",
    ]);
  });

  it("reads a pending item as received on an offline sandbox, as on a computer", async () => {
    const pending = [
      { kind: "variable", key: "TOKEN", status: "pending", code: "ok" },
    ];
    const cloud = authnHosts({
      status: 200,
      text: JSON.stringify({
        hosts: [
          hostRow(A, { online: false, items: pending }),
          hostRow(SANDBOX, {
            hostKind: "sandbox",
            online: false,
            items: pending,
          }),
        ],
      }),
    });

    const answer = await readConfigurationHostList(cloud, ENVIRONMENT_ID);

    expect(
      answer.hosts.map((host) => host.applied.map((item) => item.state)),
    ).toEqual([["received"], ["received"]]);
  });

  it("leaves out a host being purged", async () => {
    const cloud = authnHosts({
      status: 200,
      text: JSON.stringify({
        hosts: [
          hostRow(A, {}),
          hostRow(
            { hostId: "sandbox-purged", hostName: "Purged" },
            { hostKind: "sandbox", purgePending: true },
          ),
        ],
      }),
    });

    const answer = await readConfigurationHostList(cloud, ENVIRONMENT_ID);

    expect(idsOf(answer.hosts)).toEqual([A.hostId]);
  });

  it("fails the host list as not_readable when authn says the environment is gone", async () => {
    const cloud = authnHosts({
      status: 404,
      text: JSON.stringify({ code: "environment_not_found" }),
    });

    const failure = await readConfigurationHostList(cloud, ENVIRONMENT_ID).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "not_readable" });
  });
});

describe("readConfigurationHistory", () => {
  it("keeps every host state, including one whose remote access is off", async () => {
    const answer = await readConfigurationHistory(
      authnAnswering("history", {
        status: 200,
        text: JSON.stringify({
          ...historyOf([A, C, SANDBOX]),
          hostStates: historyOf([A, C, SANDBOX]).hostStates.map((host) =>
            host.hostId === C.hostId
              ? { ...host, remoteAccess: { enabled: false } }
              : host,
          ),
        }),
      }),
      { environmentId: ENVIRONMENT_ID, subject: null },
    );

    expect(idsOf(answer.hostStates)).toEqual([
      A.hostId,
      C.hostId,
      SANDBOX.hostId,
    ]);
  });
});

it.each([
  {
    idleSandboxes: "left-out",
    path: "/api/v3/environments/env-personal/hosts?include=localRow,binding,inventory&view=summary&omit=idleSandboxes",
  },
  {
    idleSandboxes: "listed",
    path: "/api/v3/environments/env-personal/hosts?include=localRow,binding,inventory&view=summary",
  },
] as const)(
  "asks for summaries with idle sandboxes $idleSandboxes",
  async ({ idleSandboxes, path }) => {
    const paths: string[] = [];
    const cloud: EnvironmentCloud = {
      ...authnHosts({ status: 404, text: "{}" }),
      transport: async ({ url }) => {
        const requested = new URL(url);
        paths.push(`${requested.pathname}${requested.search}`);
        return {
          status: 200,
          text: JSON.stringify({
            latestAvailableVersion: null,
            summaries: [],
          }),
        };
      },
    };
    await readConfigurationHostSummaries(cloud, ENVIRONMENT_ID, idleSandboxes);
    expect(paths).toEqual([path]);
  },
);
