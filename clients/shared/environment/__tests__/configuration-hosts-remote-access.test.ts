import { describe, expect, it } from "vitest";
import {
  readConfigurationHistoryAnswer,
  readConfigurationHostAnswer,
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
  it("is named only on its own computer, while a sandbox and a host that sends no field are named everywhere", async () => {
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

    const answer = await readConfigurationHostAnswer(cloud, ENVIRONMENT_ID);

    expect(idsOf(answer.shown("host-b").hosts)).toEqual([
      A.hostId,
      SANDBOX.hostId,
      "host-old",
    ]);
    expect(idsOf(answer.shown(C.hostId).hosts)).toEqual([
      A.hostId,
      C.hostId,
      SANDBOX.hostId,
      "host-old",
    ]);
  });

  it("is hidden by shown on another device, kept on its own, and reported as hidden", async () => {
    const cloud = authnHosts({
      status: 200,
      text: JSON.stringify({
        hosts: [
          hostRow(A, { remoteAccess: { enabled: true, epoch: 1 } }),
          hostRow(C, { remoteAccess: { enabled: false, epoch: 2 } }),
        ],
      }),
    });
    const answer = await readConfigurationHostAnswer(cloud, ENVIRONMENT_ID);

    const elsewhere = answer.shown("host-b");
    const onItself = answer.shown(C.hostId);
    const onNoComputer = answer.shown(null);

    expect(idsOf(elsewhere.hosts)).toEqual([A.hostId]);
    expect(elsewhere.hidden.map((host) => host.hostId)).toEqual([C.hostId]);
    expect(idsOf(onItself.hosts)).toEqual([A.hostId, C.hostId]);
    expect(onItself.hidden.map((host) => host.hostId)).toEqual([]);
    expect(idsOf(onNoComputer.hosts)).toEqual([A.hostId]);
    expect(onNoComputer.hidden.map((host) => host.hostId)).toEqual([C.hostId]);
  });

  it("is reported hidden with the facts that say whether it runs the configuration, and never its name", async () => {
    const cloud = authnHosts({
      status: 200,
      text: JSON.stringify({
        hosts: [
          hostRow(A, { remoteAccess: { enabled: true, epoch: 1 } }),
          hostRow(C, {
            remoteAccess: { enabled: false, epoch: 2 },
            hasLocalRow: true,
          }),
        ],
      }),
    });
    const answer = await readConfigurationHostAnswer(cloud, ENVIRONMENT_ID);

    const [hidden] = answer.shown("host-b").hidden;

    expect(hidden).toEqual({
      hostId: C.hostId,
      kind: "personal",
      hasLocalRow: true,
      lastReportedAt: 1_700_000_000_000,
    });
    expect(Object.keys(hidden).toSorted()).toEqual([
      "hasLocalRow",
      "hostId",
      "kind",
      "lastReportedAt",
    ]);
  });

  it("is not among sandboxes(), which returns the sandbox rows and only those", async () => {
    const cloud = authnHosts({
      status: 200,
      text: JSON.stringify({
        hosts: [
          hostRow(A, { remoteAccess: { enabled: true, epoch: 1 } }),
          hostRow(C, { remoteAccess: { enabled: false, epoch: 2 } }),
          hostRow(SANDBOX, { hostKind: "sandbox", remoteAccess: null }),
          hostRow(
            { hostId: "sandbox-purged", hostName: "Purged" },
            { hostKind: "sandbox", remoteAccess: null, purgePending: true },
          ),
        ],
      }),
    });

    const answer = await readConfigurationHostAnswer(cloud, ENVIRONMENT_ID);

    expect(idsOf(answer.sandboxes())).toEqual([SANDBOX.hostId]);
  });

  it("fails the host list as not_readable when authn says the environment is gone", async () => {
    const cloud = authnHosts({
      status: 404,
      text: JSON.stringify({ code: "environment_not_found" }),
    });

    const failure = await readConfigurationHostAnswer(
      cloud,
      ENVIRONMENT_ID,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "not_readable" });
  });
});

describe("a history answer's shown", () => {
  const history = historyOf([
    { ...A, remoteAccess: remoteOn },
    { ...C, remoteAccess: remoteOff },
    { ...SANDBOX, remoteAccess: null },
    { hostId: "host-old", hostName: "Old" },
  ]);
  const readHistory = (answer: unknown) =>
    readConfigurationHistoryAnswer(
      authnAnswering("history", {
        status: 200,
        text: JSON.stringify(answer),
      }),
      { environmentId: ENVIRONMENT_ID, subject: null },
    );

  it("hides a remote-off host by the history's own answer, with no hosts answer beside it", async () => {
    // `C` is in no hosts answer here: the history alone names it, as it does
    // for a host whose last report is older than the history's window.
    const answer = await readHistory(history);

    expect(idsOf(answer.shown("host-b").hostStates)).toEqual([
      A.hostId,
      SANDBOX.hostId,
      "host-old",
    ]);
  });

  it("keeps the remote-off host on its own computer", async () => {
    const answer = await readHistory(history);

    expect(idsOf(answer.shown(C.hostId).hostStates)).toEqual([
      A.hostId,
      C.hostId,
      SANDBOX.hostId,
      "host-old",
    ]);
  });

  it("keeps a host whose answer has no remoteAccess field, as an older authn sends none", async () => {
    const answer = await readHistory(
      historyOf([{ hostId: "host-old", hostName: "Old" }]),
    );

    expect(idsOf(answer.shown(null).hostStates)).toEqual(["host-old"]);
  });
});
