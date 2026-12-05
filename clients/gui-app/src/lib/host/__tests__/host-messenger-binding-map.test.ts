/**
 * `RuntimeHostMessenger` keeps one remote binding per target: the server
 * pool's, and ONE host's. A request for a different remote host replaces the
 * host's, a local request releases it, a transport-key change rebuilds only its
 * own entry, and none of these touches the pool's session.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearHostKeyPinStore,
  holdHostPqKeyDigest,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { hostPqKeyDigest } from "@traycer/protocol/host-transport/remote/noise-channel";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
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
}

function countingSession(label: string): CountingSession {
  let closeCalls = 0;
  return {
    label,
    get closeCalls() {
      return closeCalls;
    },
    start: vi.fn(),
    isClosed: () => false,
    isReady: () => true,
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
    getMethodSupport: () => "unknown",
    getMethodSchemaVersion: () => null,
    subscribeMethodSupport: () => () => undefined,
    noiseSuite: () => null,
    terminalFatal: () => null,
    close: () => {
      closeCalls += 1;
    },
  };
}

function remoteEntry(
  hostId: string,
  publicKey: string,
): RemoteHostDirectoryEntry {
  return {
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
    pqPublicKey: "pq-k",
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
      return build(`${params.hostId}/${params.hostPublicKey}`);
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
  const digestHost: RemoteHostDirectoryEntry = {
    ...remoteEntry("host-digest", staticKeyHex("host-digest")),
    sandbox: null,
    owner: { kind: "user", id: bearer.identity.userId },
    pqPublicKey: pqKeyWire("host-digest"),
  };
  const entries = (): readonly HostDirectoryEntry[] => [
    localEntry,
    sandbox,
    physicalHost,
    otherHost,
    digestHost,
    poolEntry,
  ];
  const hostTokens = inertHostTokenSource();
  const binding = buildRuntimeHostMessenger<HostRpcRegistry>({
    credentialRenewal: null,
    confirmRowBeforeSignIn: () => Promise.resolve(true),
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
    requestFailure: async (
      entry: HostDirectoryEntry,
      withTimeout: boolean,
    ): Promise<unknown> => {
      const options = {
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
      };
      const call = withTimeout
        ? binding.messenger.requestWithResponseTimeout(
            "host.status",
            {},
            1_000,
            options,
          )
        : binding.messenger.request("host.status", {}, options);
      return call.then(
        () => null,
        (error: unknown) => error,
      );
    },
    rotateSandboxKey: () => {
      sandbox = remoteEntry("sandbox-a", "key-2");
      return sandbox;
    },
    setSandbox: (entry: RemoteHostDirectoryEntry) => {
      sandbox = entry;
      return sandbox;
    },
    rekeySandboxPq: (pqPublicKey: string | null) => {
      sandbox = { ...sandbox, pqPublicKey };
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

  describe("a K that does not hash to the digest held for its host and S", () => {
    const digestHostId = "host-digest";
    const digestS = staticKeyHex("host-digest");
    const ownKey = pqKeyWire("host-digest");

    function digestRow(): RemoteHostDirectoryEntry {
      return {
        ...remoteEntry(digestHostId, digestS),
        sandbox: null,
        owner: { kind: "user", id: bearer.identity.userId },
        pqPublicKey: ownKey,
      };
    }

    async function hold(forKey: string): Promise<void> {
      const bytes = Uint8Array.from(Buffer.from(forKey, "base64"));
      holdHostPqKeyDigest(digestHostId, digestS, await hostPqKeyDigest(bytes));
    }

    afterEach(() => {
      clearHostKeyPinStore();
    });

    it.each([
      { label: "request", withTimeout: false },
      { label: "requestWithResponseTimeout", withTimeout: true },
    ])(
      "$label: is the ordinary connection failure, marked not sent, with no transport built",
      async ({ withTimeout }) => {
        const h = harness();
        await hold(pqKeyWire("another-valid-key"));

        const error = await h.requestFailure(digestRow(), withTimeout);

        expect(error).toBeInstanceOf(HostTransportFailureError);
        expect(
          error instanceof HostTransportFailureError &&
            wasRequestNotSent(error),
        ).toBe(true);
        expect(
          String(error instanceof Error ? error.message : ""),
        ).not.toContain("malformed");
        expect(mocks.createRemoteHostTransport).not.toHaveBeenCalled();
        h.dispose();
      },
    );

    it.each([
      { label: "request", withTimeout: false },
      { label: "requestWithResponseTimeout", withTimeout: true },
    ])(
      "$label: a K that matches the held digest builds its transport as usual",
      async ({ withTimeout }) => {
        const h = harness();
        await hold(ownKey);

        const error = await h.requestFailure(digestRow(), withTimeout);

        expect(error).toBeNull();
        expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);
        h.dispose();
      },
    );
  });

  it("rebuilds the sandbox's binding when only its K changes, and the new K reaches transport construction with the same S", async () => {
    const h = harness();
    const sandboxS = staticKeyHex("sandbox-k-only");
    const firstK = pqKeyWire("sandbox-k-only-1");
    const secondK = pqKeyWire("sandbox-k-only-2");
    const first = h.setSandbox({
      ...remoteEntry("sandbox-a", sandboxS),
      pqPublicKey: firstK,
    });
    await h.request(first);
    expect(h.opened.at(0)?.hostPqPublicKey).toBe(firstK);

    const rekeyed = h.rekeySandboxPq(secondK);
    await h.request(rekeyed);

    expect(h.opened).toHaveLength(2);
    expect(h.opened.at(1)?.hostPublicKey).toBe(sandboxS);
    expect(h.opened.at(1)?.hostPqPublicKey).toBe(secondK);
    expect(h.sessions[0]?.closeCalls).toBe(1);
    expect(h.sessions[1]?.closeCalls).toBe(0);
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
