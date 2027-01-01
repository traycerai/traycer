import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { staticKeyHex } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
/**
 * `RuntimeHostMessenger` keeps one remote binding per target: the server
 * pool's, and ONE host's. A request for a different remote host replaces the
 * host's, a local request releases it, a transport-key change rebuilds only its
 * own entry, and none of these touches the pool's session.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  type CreatePoolTransportOptions,
  type CreateRemoteTransportOptions,
  type IRemoteSession,
} from "@traycer-clients/shared/host-transport/remote/index";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { inertHostTokenSource } from "../../../../__tests__/create-fake-runner-host";
import {
  admittedRegistration,
  registrationFor,
} from "@/lib/host/test-support/admitted-registration";
import { getWindowLineageId } from "../window-lineage";
import { buildRuntimeHostMessenger } from "../host-messenger";

const mocks = vi.hoisted(() => ({
  createRemoteHostTransport: vi.fn(),
  createPoolHostTransport:
    vi.fn<
      (
        options: CreatePoolTransportOptions<
          HostRpcRegistry,
          HostStreamRpcRegistry
        >,
      ) => unknown
    >(),
}));

vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >();
    return {
      ...actual,
      createRemoteHostTransport: mocks.createRemoteHostTransport,
      createPoolHostTransport: mocks.createPoolHostTransport,
    };
  },
);

interface CountingSession extends IRemoteSession<
  HostRpcRegistry,
  HostStreamRpcRegistry
> {
  readonly label: string;
  readonly closeCalls: number;
  readonly startCalls: number;
}

function countingSession(label: string): CountingSession {
  let closeCalls = 0;
  let startCalls = 0;
  return {
    label,
    get closeCalls() {
      return closeCalls;
    },
    get startCalls() {
      return startCalls;
    },
    start: () => {
      startCalls += 1;
    },
    isClosed: () => false,
    isReady: () => true,
    noiseSuite: () => 1,
    isSilentFor: () => false,
    sendUnary: vi.fn(() => Promise.resolve({}) as never),
    subscribe: vi.fn(() => {
      throw new Error("not exercised by this test");
    }),
    subscribeAtVersion: vi.fn(() => {
      throw new Error("not exercised by this test");
    }),
    subscribeWithParamsProvider: vi.fn(() => {
      throw new Error("not exercised by this test");
    }),
    subscribeWithParamsProviderAtVersion: vi.fn(() => {
      throw new Error("not exercised by this test");
    }),
    notifyBearerRotated: vi.fn(),
    notifyCloudVerdictChanged: vi.fn(),
    wake: vi.fn(),
    forceReconnect: vi.fn(),
    redialIfWaiting: vi.fn(),
    onClosed: () => () => undefined,
    subscribeAvailabilityRecovered: () => () => undefined,
    subscribeReadinessLost: () => () => undefined,
    isHostAttached: () => true,
    subscribeHostAttached: () => () => undefined,
    getMethodSupport: () => "unknown",
    getMethodSchemaVersion: () => null,
    subscribeMethodSupport: () => () => undefined,
    terminalFatal: () => null,
    close: () => {
      closeCalls += 1;
    },
  };
}

/**
 * The row's S must be a real 32-byte key: the messenger asks which suite the
 * row admits, and a malformed S admits none, so a session that has negotiated
 * one never matches it and the binding is rebuilt on every request. The tests
 * keep naming a key by a short label; sessions are labelled by it too.
 */
const keyLabels = new Map<string, string>();

function remoteEntry(
  hostId: string,
  keyLabel: string,
): RemoteHostDirectoryEntry {
  const publicKey = staticKeyHex(`${hostId}/${keyLabel}`);
  keyLabels.set(publicKey, keyLabel);
  return {
    ...keylessDirectoryPq,
    hostId,
    label: hostId,
    kind: "remote",
    websocketUrl: "wss://relay.invalid/attach",
    version: "2.0.0",
    transportDialability: "dialable",
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
    publicKey,
    relayFuseGrace: false,
    owner: null,
    sandbox: {
      state: null,
      frozen: false,
      profile: null,
      ownerTeamName: "Team",
      ownerTeamId: "team-1",
    },
  };
}

const localEntry: HostDirectoryEntry = {
  hostId: "local-host",
  label: "This machine",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:1/",
  version: "2.0.0",
  transportDialability: "dialable",
};

const bearer = {
  getBearerToken: () => "bearer-token",
  identity: { userId: "user-1" },
};

function harness() {
  const sessions: CountingSession[] = [];
  const opened: Array<
    CreateRemoteTransportOptions<HostRpcRegistry, HostStreamRpcRegistry>
  > = [];
  const releasedWayWhenBuilt: boolean[] = [];
  const build = (label: string) => {
    const session = countingSession(label);
    sessions.push(session);
    return {
      session,
      messenger: {
        request: () => Promise.resolve({}),
        requestWithResponseTimeout: () => Promise.resolve({}),
      },
      streamClient: {},
    };
  };
  mocks.createRemoteHostTransport.mockImplementation(
    (
      params: CreateRemoteTransportOptions<
        HostRpcRegistry,
        HostStreamRpcRegistry
      >,
    ) => {
      opened.push(params);
      releasedWayWhenBuilt.push(params.opensReleasedWay());
      return build(
        `${params.hostId}/${keyLabels.get(params.hostPublicKey) ?? params.hostPublicKey}`,
      );
    },
  );
  mocks.createPoolHostTransport.mockImplementation(() => build("pool"));
  let sandbox = remoteEntry("sandbox-a", "key-1");
  let physicalHost: RemoteHostDirectoryEntry = Object.assign(
    remoteEntry("physical-team", "key-team"),
    {
      sandbox: null,
      owner: { kind: "user" as const, id: bearer.identity.userId },
    },
  );
  const otherHost = remoteEntry("host-b", "key-b");
  const entries = (): readonly HostDirectoryEntry[] => [
    localEntry,
    sandbox,
    physicalHost,
    otherHost,
    poolEntry,
  ];
  const hostTokens = inertHostTokenSource();
  let listed = true;
  const binding = buildRuntimeHostMessenger<HostRpcRegistry>({
    credentialRenewal: null,
    confirmRowBeforeSignIn: () => Promise.resolve(true),
    registrationOf: (row) =>
      registrationFor(row, listed ? admittedRegistration(sandbox) : null),
    registry: hostRpcRegistry,
    resolveTarget: (hostId) =>
      entries().find((entry) => entry.hostId === hostId) ?? null,
    auth: null,
    authnBaseUrl: "https://authn.invalid",
    hostTokens,
    requestId: () => "req-1",
    onRemoteAvailabilityRecovered: () => undefined,
    onRemoteSessionTerminal: () => undefined,
  });
  const request = async (entry: HostDirectoryEntry): Promise<void> => {
    await binding.messenger
      .request(
        "host.status",
        {},
        {
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
          idempotencyKey: null,
          authority: {
            endpoint: {
              hostId: entry.hostId,
              websocketUrl: entry.websocketUrl ?? "",
            },
            bearer,
            abortSignal: new AbortController().signal,
          },
        },
      )
      .catch(() => undefined);
  };
  return {
    sessions,
    request,
    withdraw: () => {
      listed = false;
    },
    revise: (revision: string) =>
      (sandbox = { ...sandbox, registrationRevision: revision }),
    rotateSandboxKey: () => {
      sandbox = remoteEntry("sandbox-a", "key-2");
      return sandbox;
    },
    physicalHost: () => physicalHost,
    transferPhysicalHostToTeam: () => {
      physicalHost = Object.assign(remoteEntry("physical-team", "key-team"), {
        sandbox: null,
        owner: { kind: "team" as const, id: "team-a", name: "Alpha" },
      });
      return physicalHost;
    },
    opened,
    releasedWayWhenBuilt,
    hostTokens,
    sandbox: () => sandbox,
    otherHost: () => otherHost,
    dispose: () => binding.dispose(),
  };
}

function parseLineage(value: string): { id: string; number: number } {
  const separator = value.lastIndexOf(".");
  return {
    id: value.slice(0, separator),
    number: Number(value.slice(separator + 1)),
  };
}

function sessionFor(
  sessions: readonly CountingSession[],
  label: string,
): CountingSession {
  const session = sessions.find((candidate) => candidate.label === label);
  if (session === undefined) {
    throw new Error(`no session built for ${label}`);
  }
  return session;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("RuntimeHostMessenger binding map", () => {
  it("sends the page's own number on a computer's OPEN, and a higher one on each OPEN to the pool", async () => {
    const h = harness();

    await h.request(poolEntry);
    await h.request(h.physicalHost());

    expect(mocks.createPoolHostTransport).toHaveBeenCalledTimes(1);
    const poolSource =
      mocks.createPoolHostTransport.mock.calls.at(0)?.[0].windowLineageId;
    if (poolSource === undefined)
      throw new Error("expected pool window lineage");
    const first = parseLineage(poolSource());
    const second = parseLineage(poolSource());
    expect(first.id).toBe(second.id);
    expect(second.number).toBeGreaterThan(first.number);
    expect(`${first.id}.${first.number}`).toBe(getWindowLineageId());

    expect(h.opened).toHaveLength(1);
    expect(h.opened.at(0)?.windowLineageId?.()).toBe(getWindowLineageId());
    h.dispose();
  });

  it("holds a sandbox session and a pool session and alternating requests close neither", async () => {
    const h = harness();
    for (let round = 0; round < 3; round += 1) {
      await h.request(h.sandbox());
      await h.request(poolEntry);
    }
    expect(h.sessions.map((session) => session.label).sort()).toEqual([
      "pool",
      "sandbox-a/key-1",
    ]);
    expect(h.sessions.every((session) => session.closeCalls === 0)).toBe(true);
    h.dispose();
  });

  it("keeps the binding a nested request installed, and releases the outer build's session unstarted", async () => {
    const h = harness();
    const target = h.otherHost();
    const sessionsBuilt: CountingSession[] = [];
    const dispatched: string[] = [];
    let builds = 0;
    const nestedRequests: Promise<void>[] = [];
    mocks.createRemoteHostTransport.mockImplementation(() => {
      builds += 1;
      const label = `build-${builds}`;
      const session = countingSession(label);
      sessionsBuilt.push(session);
      // A listener the build's sweep runs dispatches through the same
      // messenger, which builds and installs this host's binding first.
      if (builds === 1) nestedRequests.push(h.request(target));
      return {
        session,
        messenger: {
          request: () => {
            dispatched.push(label);
            return Promise.resolve({});
          },
          requestWithResponseTimeout: () => {
            dispatched.push(label);
            return Promise.resolve({});
          },
        },
        streamClient: {},
      };
    });

    await h.request(target);
    await Promise.all(nestedRequests);

    expect(sessionsBuilt).toHaveLength(2);
    const [outer, winner] = sessionsBuilt;
    // Both requests went to the nested binding; the outer's view was
    // released without ever being started.
    expect(dispatched).toEqual(["build-2", "build-2"]);
    expect(outer.closeCalls).toBe(1);
    expect(outer.startCalls).toBe(0);
    expect(winner.closeCalls).toBe(0);
    expect(winner.startCalls).toBe(1);
    // The binding stays: a later request builds nothing, and releasing it
    // still closes the nested session.
    await h.request(target);
    expect(builds).toBe(2);
    expect(dispatched).toEqual(["build-2", "build-2", "build-2"]);
    h.dispose();
    expect(winner.closeCalls).toBe(1);
  });

  it("refuses the retired request when releasing a binding changes the listing", async () => {
    const h = harness();
    await h.request(h.revise("6"));
    const prior = h.sessions[0];
    const release = prior.close.bind(prior);
    vi.spyOn(prior, "close").mockImplementationOnce(() => {
      release();
      h.revise("12");
    });
    const sent = vi.fn(() => Promise.resolve({}));
    const seen: string[] = [];
    mocks.createRemoteHostTransport.mockImplementation(() => {
      seen.push(h.sandbox().registrationRevision ?? "none");
      return {
        session: countingSession("replacement"),
        messenger: { request: sent },
        streamClient: {},
      };
    });
    await h.request(h.revise("7"));
    expect(h.sandbox().registrationRevision).toBe("12");
    expect.soft(seen).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
    h.dispose();
  });

  it("does not dispatch the older call on a nested replacement with identical keys", async () => {
    const h = harness();
    const prior = h.revise("7");
    const built: CountingSession[] = [];
    const sent = vi.fn((_session: CountingSession) => Promise.resolve({}));
    const nested: Promise<void>[] = [];
    mocks.createRemoteHostTransport.mockImplementation(() => {
      const session = countingSession(String(built.length));
      built.push(session);
      if (built.length === 1) nested.push(h.request(h.revise("12")));
      return {
        session,
        messenger: { request: () => sent(session) },
        streamClient: {},
      };
    });
    await h.request(prior);
    await Promise.all(nested);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledWith(built[1]);
    expect(built[0].closeCalls).toBe(1);
    await h.request(h.sandbox());
    expect(built).toHaveLength(2);
    expect(built[1].closeCalls).toBe(0);
    h.dispose();
  });

  it("opens a numbered computer under its live admission, and not once that is withdrawn", async () => {
    const h = harness();
    await h.request(h.revise("7"));
    expect(h.opened[0]?.registration?.admission.row).toMatchObject({
      hostId: h.sandbox().hostId,
      registrationRevision: "7",
    });
    h.withdraw();
    await h.request(h.revise("12"));
    expect(h.opened).toHaveLength(1);
    expect(h.sessions.map((x) => x.closeCalls)).toEqual([1]);
    h.dispose();
  });

  it("evicts a live binding once when the same keys acquire a new registration", async () => {
    const h = harness();
    await h.request(h.revise("7"));
    await h.request(h.revise("12"));
    await h.request(h.revise("12"));
    expect(h.sessions.map((x) => x.closeCalls)).toEqual([1, 0]);
    h.dispose();
  });

  it("rebuilds only the sandbox's binding on a transport-key change", async () => {
    const h = harness();
    await h.request(h.sandbox());
    await h.request(poolEntry);

    const rotated = h.rotateSandboxKey();
    await h.request(rotated);

    expect(sessionFor(h.sessions, "sandbox-a/key-1").closeCalls).toBe(1);
    expect(sessionFor(h.sessions, "sandbox-a/key-2").closeCalls).toBe(0);
    expect(sessionFor(h.sessions, "pool").closeCalls).toBe(0);
    h.dispose();
  });

  it("rebuilds a person's own computer's binding without the sign-in when the host moves to a team", async () => {
    const h = harness();
    await h.request(h.physicalHost());
    h.transferPhysicalHostToTeam();
    await h.request(h.physicalHost());

    // The binding's session decides at build whether the sign-in may go to
    // this host, so the owner change must replace it.
    expect(h.sessions).toHaveLength(2);
    expect(h.sessions[0]?.closeCalls).toBe(1);
    expect(h.sessions[1]?.closeCalls).toBe(0);
    expect(h.releasedWayWhenBuilt).toEqual([true, false]);
    // The replaced session's row is read live, so it too sends no sign-in now.
    expect(h.opened[0]?.opensReleasedWay()).toBe(false);
    h.dispose();
  });

  it("replaces the sandbox's binding, not the pool's, when a different remote host is requested", async () => {
    const h = harness();
    await h.request(h.sandbox());
    await h.request(poolEntry);

    await h.request(h.otherHost());

    expect(sessionFor(h.sessions, "sandbox-a/key-1").closeCalls).toBe(1);
    expect(sessionFor(h.sessions, "host-b/key-b").closeCalls).toBe(0);
    expect(sessionFor(h.sessions, "pool").closeCalls).toBe(0);
    h.dispose();
  });

  it("releases the host binding, not the pool's, on a local request", async () => {
    const h = harness();
    await h.request(h.sandbox());
    await h.request(poolEntry);

    await h.request(localEntry);

    expect(sessionFor(h.sessions, "sandbox-a/key-1").closeCalls).toBe(1);
    expect(sessionFor(h.sessions, "pool").closeCalls).toBe(0);
    h.dispose();
  });
});
