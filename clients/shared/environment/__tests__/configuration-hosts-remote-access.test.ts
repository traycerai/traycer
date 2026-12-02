import { describe, expect, it } from "vitest";
import {
  listConfigurationHosts,
  shownConfigurationHistory,
  shownConfigurationHosts,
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

function authnHosts(answer: EnvironmentTransportAnswer): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "test-bearer" },
    onOriginSignIn: () => true,
    transport: ({ url }) => {
      if (
        new URL(url).pathname.endsWith(`/environments/${ENVIRONMENT_ID}/hosts`)
      ) {
        return Promise.resolve(answer);
      }
      return Promise.reject(new Error("Unexpected environment read"));
    },
  };
}

const remoteOn = { enabled: true } as const;
const remoteOff = { enabled: false } as const;

function historyOf(
  hostStates: readonly {
    hostId: string;
    hostName: string;
    remoteAccess?: { enabled: boolean } | null;
  }[],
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

describe("a computer with Remote access off in an environment's hosts", () => {
  it("is kept in the host list with its Remote access, and a sandbox's is null", async () => {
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

    const list = await listConfigurationHosts(cloud, ENVIRONMENT_ID);

    expect(list.hosts.map((host) => [host.hostId, host.remoteAccess])).toEqual([
      [A.hostId, remoteOn],
      [C.hostId, remoteOff],
      [SANDBOX.hostId, null],
      ["host-old", null],
    ]);
  });

  it("is hidden by shownConfigurationHosts on another device, kept on its own, and reported as hidden", async () => {
    const cloud = authnHosts({
      status: 200,
      text: JSON.stringify({
        hosts: [
          hostRow(A, { remoteAccess: { enabled: true, epoch: 1 } }),
          hostRow(C, { remoteAccess: { enabled: false, epoch: 2 } }),
        ],
      }),
    });
    const list = await listConfigurationHosts(cloud, ENVIRONMENT_ID);

    const elsewhere = shownConfigurationHosts(list, "host-b");
    const onItself = shownConfigurationHosts(list, C.hostId);

    expect(idsOf(elsewhere.hosts)).toEqual([A.hostId]);
    expect(elsewhere.hiddenHostIds).toEqual([C.hostId]);
    expect(idsOf(onItself.hosts)).toEqual([A.hostId, C.hostId]);
    expect(onItself.hiddenHostIds).toEqual([]);
  });

  it("fails the host list as not_readable when authn says the environment is gone", async () => {
    const cloud = authnHosts({
      status: 404,
      text: JSON.stringify({ code: "environment_not_found" }),
    });

    const failure = await listConfigurationHosts(cloud, ENVIRONMENT_ID).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "not_readable" });
  });
});

describe("shownConfigurationHistory", () => {
  const history = historyOf([
    { ...A, remoteAccess: remoteOn },
    { ...C, remoteAccess: remoteOff },
    { ...SANDBOX, remoteAccess: null },
    { hostId: "host-old", hostName: "Old" },
  ]);

  it("hides a remote-off host by the history's own answer, with no hosts answer beside it", () => {
    // `C` is in no hosts answer here: the history alone names it, as it does
    // for a host whose last report is older than the history's window.
    expect(
      idsOf(shownConfigurationHistory(history, "host-b").hostStates),
    ).toEqual([A.hostId, SANDBOX.hostId, "host-old"]);
  });

  it("keeps the remote-off host on its own computer", () => {
    expect(
      idsOf(shownConfigurationHistory(history, C.hostId).hostStates),
    ).toEqual([A.hostId, C.hostId, SANDBOX.hostId, "host-old"]);
  });

  it("keeps a host whose answer has no remoteAccess field, as an older authn sends none", () => {
    const older = historyOf([{ hostId: "host-old", hostName: "Old" }]);

    expect(idsOf(shownConfigurationHistory(older, null).hostStates)).toEqual([
      "host-old",
    ]);
  });
});
