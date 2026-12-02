import { describe, expect, it } from "vitest";
import {
  listConfigurationHosts,
  readShownConfigurationHistory,
} from "../configuration-hosts";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentTransportAnswer,
} from "../environment-cloud";

const ENVIRONMENT_ID = "env-personal";
const A = { hostId: "host-a", hostName: "Studio Mac" } as const;
const C = { hostId: "host-c", hostName: "Garage PC" } as const;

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

function historyState(host: { hostId: string; hostName: string }) {
  return {
    ...host,
    state: "applied",
    reason: null,
    at: 1_700_000_000_000,
    lastReportedAt: 1_700_000_000_000,
  };
}

/** authn answering `hosts` and the history of `hostStates` for one environment. */
function authnAnswering(options: {
  readonly hosts: EnvironmentTransportAnswer;
  readonly hostStates: readonly { hostId: string; hostName: string }[];
}): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "test-bearer" },
    onOriginSignIn: () => true,
    transport: ({ url }) => {
      const { pathname } = new URL(url);
      if (pathname.endsWith(`/environments/${ENVIRONMENT_ID}/hosts`)) {
        return Promise.resolve(options.hosts);
      }
      if (pathname.endsWith(`/environments/${ENVIRONMENT_ID}/history`)) {
        return Promise.resolve({
          status: 200,
          text: JSON.stringify({
            entries: [],
            readerScope: "full",
            hostStates: options.hostStates.map(historyState),
          }),
        });
      }
      return Promise.reject(new Error("Unexpected environment read"));
    },
  };
}

const bothHosts: EnvironmentTransportAnswer = {
  status: 200,
  text: JSON.stringify({
    hosts: [
      hostRow(A, { remoteAccess: { enabled: true, epoch: 1 } }),
      hostRow(C, { remoteAccess: { enabled: false, epoch: 2 } }),
    ],
  }),
};
const environmentGone: EnvironmentTransportAnswer = {
  status: 404,
  text: JSON.stringify({ code: "environment_not_found" }),
};
const historyRequest = { environmentId: ENVIRONMENT_ID, subject: null };

describe("a computer with Remote access off in an environment's hosts", () => {
  it("is left out of the host list on another computer and kept on its own", async () => {
    const cloud = authnAnswering({ hosts: bothHosts, hostStates: [] });

    const elsewhere = await listConfigurationHosts(
      cloud,
      ENVIRONMENT_ID,
      "host-b",
    );
    const onItself = await listConfigurationHosts(
      cloud,
      ENVIRONMENT_ID,
      C.hostId,
    );

    expect(elsewhere.hosts.map((host) => host.hostId)).toEqual([A.hostId]);
    expect(onItself.hosts.map((host) => host.hostId)).toEqual([
      A.hostId,
      C.hostId,
    ]);
  });

  it("is left out of the history's host states on another computer and kept on its own", async () => {
    const cloud = authnAnswering({
      hosts: bothHosts,
      hostStates: [A, C],
    });

    const elsewhere = await readShownConfigurationHistory(
      cloud,
      historyRequest,
      null,
    );
    const onItself = await readShownConfigurationHistory(
      cloud,
      historyRequest,
      C.hostId,
    );

    expect(elsewhere.hostStates.map((host) => host.hostId)).toEqual([A.hostId]);
    expect(onItself.hostStates.map((host) => host.hostId)).toEqual([
      A.hostId,
      C.hostId,
    ]);
  });

  it("fails the list and the history as not_readable when authn says the environment is gone", async () => {
    const cloud = authnAnswering({
      hosts: environmentGone,
      hostStates: [A],
    });

    for (const read of [
      listConfigurationHosts(cloud, ENVIRONMENT_ID, A.hostId),
      readShownConfigurationHistory(cloud, historyRequest, A.hostId),
    ]) {
      const failure = await read.then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(EnvironmentCloudError);
      expect(failure).toMatchObject({ kind: "not_readable" });
    }
  });
});
