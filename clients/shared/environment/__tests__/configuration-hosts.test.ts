import { describe, expect, it } from "vitest";
import {
  readConfigurationHistory,
  readConfigurationHostList,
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
