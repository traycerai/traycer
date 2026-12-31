import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { pqKeyWire } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { FakeStreamSession } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { applyDirectoryRegistrations } from "@traycer-clients/shared/host-client/host-key-pin";
import {
  memoryRegistrations,
  clearRegistrations,
} from "@traycer-clients/shared/host-client/host-registration";
import { hostRegistryUrl } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  remoteEntry as routingRemoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  RemoteStreamClient,
  type CreateRemoteTransportOptions,
  type IRemoteSession,
} from "@traycer-clients/shared/host-transport/remote/index";
import { inertHostTokenSource } from "../../../../__tests__/create-fake-runner-host";
import type {
  FatalErrorDetails,
  SchemaVersion,
} from "@traycer/protocol/framework/index";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";

// One global client shared between the mocked `useHostClient` and the tests.
const globalClientRef = vi.hoisted(() => ({
  value: null as HostClient<HostRpcRegistry> | null,
  // Bumped by a test to make `useHostClient()` hand back a NEW requester on
  // the next render - what production does when the effective host moves.
  requesterEpoch: 0,
  requester: null as HostClient<HostRpcRegistry> | null,
  requesterFor: -1,
}));

// Only the network boundary is replaced; every other export of this barrel
// stays REAL, matching `runtime-messenger-availability.test.ts`.
const mocks = vi.hoisted(() => ({
  createRemoteHostTransport: vi.fn(),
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
    };
  },
);

vi.mock("@/lib/host/runtime", () => {
  const spine = () => {
    if (globalClientRef.value === null) {
      throw new Error("test global client not configured");
    }
    return globalClientRef.value;
  };
  return {
    // A requester re-minted per `requesterEpoch`, which is what production
    // `useHostClient()` hands back whenever the effective host moves. The hook
    // under test must take its auth base from the BINDING's client (the stable
    // spine) instead - with the requester in its build effect's deps, every
    // Activate/failover tore down and re-dialed unrelated stream clients.
    useHostClient: () => {
      if (globalClientRef.requesterFor !== globalClientRef.requesterEpoch) {
        globalClientRef.requester = spine().createRequesterForHostId(null);
        globalClientRef.requesterFor = globalClientRef.requesterEpoch;
      }
      return globalClientRef.requester ?? spine();
    },
    useHostBinding: () => ({ hostClient: spine(), hostId: null }),
  };
});

// The build effect lists `hostTokens` by identity; a fresh source per read would retrigger it.
const runnerHost = vi.hoisted(() => ({
  hostTokens: null as HostTokenSource | null,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => {
    runnerHost.hostTokens ??= inertHostTokenSource();
    return {
      authnBaseUrl: "http://localhost:5005",
      hostTokens: runnerHost.hostTokens,
    };
  },
}));

import {
  useHostStreamClientBindingFor,
  useHostStreamClientFor,
} from "@/hooks/host/use-host-stream-client-for";
import { resetHostStreamClientCacheForTest } from "@/lib/host/host-stream-client-cache";
import { retryHostDoor } from "@/lib/host/host-door-retry";
import { useAuthStore } from "@/stores/auth/auth-store";

// The SPINE `useHostClient` hands back in this suite - never bound to any one
// host (redesign P4.2 deleted the active slot `.bind()` used to fill).
const knownHostEntries = new Map<string, HostDirectoryEntry>([
  [mockLocalHostEntry.hostId, { ...mockLocalHostEntry, version: "2.0.0" }],
]);

function buildGlobalClient(withContext: boolean): HostClient<HostRpcRegistry> {
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (hostId) => knownHostEntries.get(hostId) ?? null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {},
    }),
  });
  if (withContext) {
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
      }),
    );
  }
  return client;
}

const TARGET_B: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-b",
  websocketUrl: "ws://127.0.0.1:59999/rpc",
  version: "2.0.0",
};

interface ControllableSession extends IRemoteSession<
  HostRpcRegistry,
  HostStreamRpcRegistry
> {
  /** How many availability listeners are attached RIGHT NOW - the whole point. */
  readonly availabilityListenerCount: number;
  readonly closeCalls: number;
  /**
   * Settable, because "already ready when the binding subscribes" is a state
   * the cache produces routinely (a warm keep-warm hit) and one in which NO
   * boundary will ever be emitted - `subscribeAvailabilityRecovered` reports a
   * recovery, not the current state.
   */
  ready: boolean;
  /**
   * Settable BEFORE `emitClosed()` to play a terminal session fatal (the real
   * session records the verdict, then closes and notifies). Left null,
   * `emitClosed` plays a routine cache retirement - the distinction the
   * messenger's `onClosed` handler keys on.
   */
  fatal: FatalErrorDetails | null;
  emitReady(): void;
  emitClosed(): void;
  setMethodSupport(
    support: StreamMethodSupport,
    schemaVersion: SchemaVersion | null,
  ): void;
}

function controllableSession(): ControllableSession {
  const availability = new Set<() => void>();
  const closed = new Set<() => void>();
  const methodSupportListeners = new Set<() => void>();
  let closeCalls = 0;
  let terminallyClosed = false;
  let methodSupport: StreamMethodSupport = "unknown";
  let methodSchemaVersion: SchemaVersion | null = null;
  const session: ControllableSession = {
    ready: false,
    fatal: null,
    get availabilityListenerCount() {
      return availability.size;
    },
    get closeCalls() {
      return closeCalls;
    },
    emitReady: () => {
      // Mirror production ordering: the phase flips to ready BEFORE the
      // boundary listeners run, so a listener that re-reads `isReady()` sees
      // the state its notification describes.
      session.ready = true;
      for (const listener of [...availability]) {
        listener();
      }
    },
    emitClosed: () => {
      terminallyClosed = true;
      session.ready = false;
      for (const listener of [...closed]) {
        listener();
      }
      // Deliberately does NOT clear the listener sets, though a real session
      // does: `availabilityListenerCount` assertions must keep measuring
      // whether the code under test detached, not whether the fake swept.
    },
    start: vi.fn(),
    // False while merely RELEASED - a released session lingers, which is
    // exactly the state this file is about - but true once `emitClosed` has
    // fired, matching a real session that is already closed when it notifies
    // its closed-listeners. NOT flipped by `close()`, which plays the cache
    // view's release, not a terminal close.
    isClosed: () => terminallyClosed,
    isReady: () => session.ready,
    noiseSuite: () => (session.ready ? 1 : null),
    // Structural member: this fake models readiness, never silence.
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
    onClosed: (listener) => {
      // Production refuses new listeners once closed and hands back a noop
      // unsubscribe; a fake that kept accepting them could mint a
      // wrong-reason pass for lifecycle tests.
      if (terminallyClosed) {
        return () => undefined;
      }
      closed.add(listener);
      return () => closed.delete(listener);
    },
    subscribeAvailabilityRecovered: (listener) => {
      if (terminallyClosed) {
        return () => undefined;
      }
      availability.add(listener);
      return () => availability.delete(listener);
    },
    subscribeReadinessLost: () => () => undefined,
    isHostAttached: () => session.ready,
    subscribeHostAttached: () => () => undefined,
    getMethodSupport: () => methodSupport,
    getMethodSchemaVersion: () => methodSchemaVersion,
    subscribeMethodSupport: (listener) => {
      methodSupportListeners.add(listener);
      return () => {
        methodSupportListeners.delete(listener);
      };
    },
    terminalFatal: () => session.fatal,
    setMethodSupport: (support, schemaVersion) => {
      methodSupport = support;
      methodSchemaVersion = schemaVersion;
      for (const listener of methodSupportListeners) listener();
    },
    close: () => {
      closeCalls += 1;
    },
  };
  return session;
}

const FROZEN_SANDBOX_TARGET: RemoteHostDirectoryEntry = {
  ...keylessDirectoryPq,
  hostId: "sandbox-frozen-1",
  label: "Frozen sandbox",
  kind: "remote",
  websocketUrl: "wss://relay.invalid/attach",
  version: "1.2.3",
  transportDialability: "dialable",
  remoteStatus: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt: null,
  },
  publicKey: "pubkey-frozen-sandbox",
  relayFuseGrace: false,
  owner: null,
  sandbox: {
    state: "suspended",
    frozen: true,
    profile: "agent",
    ownerTeamName: null,
    ownerTeamId: null,
  },
};

function frozenFatal(): FatalErrorDetails {
  return {
    code: "SANDBOX_FROZEN",
    reason: "This sandbox is paused because your credits ran out.",
    incompatibleMethods: null,
    upgradeGuidance: null,
  };
}

describe("useHostStreamClientFor", () => {
  beforeEach(() => {
    // These cases pin the legacy per-socket local transport. The mux path has
    // separate coverage through its public consumer and carrier seams.
    localStorage.setItem("traycer:disable-local-stream-mux", "");
  });

  afterEach(() => {
    cleanup();
    globalClientRef.value = null;
    resetHostStreamClientCacheForTest();
    mocks.createRemoteHostTransport.mockReset();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not rebuild its stream client in a loop when a frozen sandbox's session ends with SANDBOX_FROZEN", async () => {
    vi.useFakeTimers();
    globalClientRef.value = buildGlobalClient(true);
    const sessions: ControllableSession[] = [];
    mocks.createRemoteHostTransport.mockImplementation(() => {
      const session = controllableSession();
      sessions.push(session);
      return { session, streamClient: new RemoteStreamClient(session) };
    });

    renderHook(() => useHostStreamClientFor(FROZEN_SANDBOX_TARGET, null));
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);

    act(() => {
      sessions[0].fatal = frozenFatal();
      sessions[0].emitClosed();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);
  });

  it("reopens this host's paced rebuild now and keeps the quick-close streak", async () => {
    vi.useFakeTimers();
    globalClientRef.value = buildGlobalClient(true);
    const sessions: ControllableSession[] = [];
    mocks.createRemoteHostTransport.mockImplementation(() => {
      const session = controllableSession();
      sessions.push(session);
      return { session, streamClient: new RemoteStreamClient(session) };
    });
    const retryTarget: RemoteHostDirectoryEntry = {
      ...FROZEN_SANDBOX_TARGET,
      hostId: "host-retry-binding",
      label: "Retry host",
      sandbox: null,
    };

    renderHook(() => useHostStreamClientFor(retryTarget, null));
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);

    act(() => {
      sessions[0].emitClosed();
    });
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(2);

    act(() => {
      sessions[1].emitClosed();
    });
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(2);

    await act(async () => {
      await retryHostDoor("another-host", inertHostTokenSource());
    });
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(2);

    await act(async () => {
      await retryHostDoor(retryTarget.hostId, inertHostTokenSource());
    });
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(3);

    act(() => {
      sessions[2].emitClosed();
    });
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_999);
    });
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(4);
  });

  it("returns null when there is no target", () => {
    globalClientRef.value = buildGlobalClient(true);
    const { result } = renderHook(() => useHostStreamClientFor(null, null));
    expect(result.current).toBeNull();
  });

  it("returns null when there is no authenticated request context", () => {
    globalClientRef.value = buildGlobalClient(false);
    const { result } = renderHook(() => useHostStreamClientFor(TARGET_B, null));
    expect(result.current).toBeNull();
  });

  // `setRequestContext` swaps the context inside the one spine client. The
  // compiled hook memoized its read on that stable object, so a sign-in after
  // mount left the host's stream client unbuilt until the host changed. The
  // sign-in's own announcement is the only thing that re-renders the hook here.
  it("builds the stream client once the spine signs in", () => {
    const globalClient = buildGlobalClient(false);
    globalClientRef.value = globalClient;
    const { result } = renderHook(() => useHostStreamClientFor(TARGET_B, null));
    expect(result.current).toBeNull();

    act(() => {
      globalClient.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "tok-1",
        }),
      );
    });
    expect(result.current).toBeInstanceOf(WsStreamClient);
  });

  it("builds a stream client for the chosen host without moving the global active host", () => {
    const globalClient = buildGlobalClient(true);
    globalClientRef.value = globalClient;
    const { result } = renderHook(() => useHostStreamClientFor(TARGET_B, null));
    expect(result.current).toBeInstanceOf(WsStreamClient);
    // Building a transient stream client for host B must not give the global
    // SPINE an active host of its own (no global side effect) - it stays
    // unbound (redesign P4.2 deleted the active slot `.bind()` used to set).
    expect(globalClient.getActiveHostId()).toBeNull();
  });

  it("memoizes for a stable target and rebuilds for a different host", () => {
    globalClientRef.value = buildGlobalClient(true);
    const { result, rerender } = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: TARGET_B } },
    );
    const first = result.current;
    expect(first).not.toBeNull();

    rerender({ target: TARGET_B });
    expect(result.current).toBe(first);

    const targetC: HostDirectoryEntry = { ...TARGET_B, hostId: "host-c" };
    rerender({ target: targetC });
    expect(result.current).not.toBe(first);
  });

  it("keeps an equal-floor cache hit and releases its owner when the row drops below the floor", () => {
    const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
    globalClientRef.value = buildGlobalClient(true);
    const { result, rerender } = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: TARGET_B } },
    );
    const atFloorClient = result.current;
    expect(atFloorClient).toBeInstanceOf(WsStreamClient);

    rerender({ target: { ...TARGET_B, label: "Same endpoint" } });
    expect(result.current).toBe(atFloorClient);
    expect(closeSpy).not.toHaveBeenCalled();

    rerender({ target: { ...TARGET_B, version: "1.5.4" } });
    expect(result.current).toBeNull();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy.mock.contexts[0]).toBe(atFloorClient);
  });

  it("shares an at-floor remote cache hit and releases each owner when appVersion drops below the floor", () => {
    const session = controllableSession();
    mocks.createRemoteHostTransport.mockImplementation(() => ({
      session,
      streamClient: new RemoteStreamClient(session),
    }));
    globalClientRef.value = buildGlobalClient(true);
    const remoteBase = routingRemoteEntry("remote-floor-cache", null);
    const targetAtFloor: RemoteHostDirectoryEntry = {
      ...remoteBase,
      version: "9.9.9",
      remoteStatus: {
        ...remoteBase.remoteStatus,
        appVersion: "2.0.0",
      },
    };
    const firstOwner = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: targetAtFloor } },
    );
    const sharedClient = firstOwner.result.current;
    expect(sharedClient).toBeInstanceOf(RemoteStreamClient);

    const secondOwner = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: targetAtFloor } },
    );
    expect(secondOwner.result.current).toBe(sharedClient);
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);

    const stillAtFloor: RemoteHostDirectoryEntry = {
      ...targetAtFloor,
      remoteStatus: {
        ...targetAtFloor.remoteStatus,
        appVersion: "2.1.0",
      },
    };
    firstOwner.rerender({ target: stillAtFloor });
    secondOwner.rerender({ target: stillAtFloor });
    expect(firstOwner.result.current).toBe(sharedClient);
    expect(secondOwner.result.current).toBe(sharedClient);
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);
    expect(session.closeCalls).toBe(0);

    const belowFloor: RemoteHostDirectoryEntry = {
      ...stillAtFloor,
      remoteStatus: {
        ...stillAtFloor.remoteStatus,
        appVersion: "1.5.4",
      },
    };
    firstOwner.rerender({ target: belowFloor });
    expect(firstOwner.result.current).toBeNull();
    expect(session.closeCalls).toBe(0);

    secondOwner.rerender({ target: belowFloor });
    expect(secondOwner.result.current).toBeNull();
    expect(session.closeCalls).toBe(1);
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);
  });

  it("does not rebuild when the app-wide requester is re-minted (an effective-host move)", () => {
    // `useHostClient()` returns a requester pinned to the effective host and
    // re-minted when that host moves. This hook needs only the transport
    // identity - request context, user id, bearer rotation - which every
    // requester binds to the same underlying client, so it reads the
    // BINDING's client. With the requester in the build effect's deps, an
    // Activate or failover tore down and re-dialed every stream this hook
    // owns, including ones bound to hosts the move never touched, and the
    // notifications provider read its local stream's fresh instance as a
    // respawn and wiped its replica.
    globalClientRef.value = buildGlobalClient(true);
    const { result, rerender } = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: TARGET_B } },
    );
    const first = result.current;
    expect(first).not.toBeNull();

    globalClientRef.requesterEpoch += 1;
    rerender({ target: TARGET_B });
    expect(result.current).toBe(first);
  });

  it("does not rebuild when a fresh entry has the same transport identity", async () => {
    const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
    globalClientRef.value = buildGlobalClient(true);
    const { result, rerender } = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: TARGET_B } },
    );
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);

    rerender({
      target: {
        ...TARGET_B,
        label: "Renamed host",
      },
    });

    expect(result.current).toBe(first);
    expect(closeSpy).not.toHaveBeenCalled();

    cleanup();
    await Promise.resolve();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy.mock.contexts[0]).toBe(first);
  });

  it("rebuilds when the same host id receives a new websocket URL", async () => {
    const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
    globalClientRef.value = buildGlobalClient(true);
    const { result, rerender } = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: TARGET_B } },
    );
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);

    rerender({
      target: {
        ...TARGET_B,
        websocketUrl: "ws://127.0.0.1:60000/rpc",
      },
    });

    expect(result.current).toBeInstanceOf(WsStreamClient);
    expect(result.current).not.toBe(first);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy.mock.contexts[0]).toBe(first);

    const second = result.current;
    cleanup();
    await Promise.resolve();
    expect(closeSpy).toHaveBeenCalledTimes(2);
    expect(closeSpy.mock.contexts[1]).toBe(second);
  });

  it("reopens a sole holder's stream when its remote's owner becomes a team, and leaves a stream another holder shares to the host", () => {
    const transportSessions: ControllableSession[] = [];
    const opened: Array<
      CreateRemoteTransportOptions<HostRpcRegistry, HostStreamRpcRegistry>
    > = [];
    mocks.createRemoteHostTransport.mockImplementation(
      (
        options: CreateRemoteTransportOptions<
          HostRpcRegistry,
          HostStreamRpcRegistry
        >,
      ) => {
        opened.push(options);
        const session = controllableSession();
        transportSessions.push(session);
        return { session, streamClient: new RemoteStreamClient(session) };
      },
    );
    globalClientRef.value = buildGlobalClient(true);
    const personalEntry: RemoteHostDirectoryEntry & {
      readonly owner: HostOwnerPrincipal;
    } = Object.assign(
      {
        ...FROZEN_SANDBOX_TARGET,
        hostId: "physical-team-host",
        label: "Physical host",
        sandbox: null,
      },
      { owner: { kind: "user", id: "user-a" } as const },
    );
    const teamEntry: RemoteHostDirectoryEntry & {
      readonly owner: HostOwnerPrincipal;
    } = Object.assign(
      { ...personalEntry },
      {
        owner: {
          kind: "team",
          id: "team-a",
          name: "Alpha",
        } as const,
      },
    );
    const soleSurface = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: personalEntry } },
    );
    const first = soleSurface.result.current;
    expect(transportSessions).toHaveLength(1);

    soleSurface.rerender({ target: teamEntry });
    const reopened = soleSurface.result.current;
    expect(reopened).not.toBe(first);
    expect(transportSessions).toHaveLength(2);
    expect(transportSessions[0].closeCalls).toBe(1);
    expect(opened[1]?.hostTokens).toBe(runnerHost.hostTokens);

    // The client cache keys no owner, so a shared stream is ended by the host's close.
    const sibling = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: teamEntry } },
    );
    expect(sibling.result.current).toBe(reopened);
    soleSurface.rerender({ target: personalEntry });
    expect(soleSurface.result.current).toBe(reopened);
    expect(transportSessions).toHaveLength(2);
    expect(transportSessions[1].closeCalls).toBe(0);

    soleSurface.unmount();
    expect(transportSessions[1].closeCalls).toBe(0);
    sibling.unmount();
    expect(transportSessions[1].closeCalls).toBe(1);
  });

  it("keeps a healthy LOCAL client across a cloud-capability restoration", async () => {
    // The restoration rebuild exists for remote bindings, whose attach grant
    // consults the verdict. A local binding never asked.
    globalClientRef.value = buildGlobalClient(true);
    const profile = { userId: "u1", userName: "U", email: "u@example.com" };
    useAuthStore
      .getState()
      .setUnverifiedSession(profile, { userId: "u1", username: "U" });
    try {
      const { result } = renderHook(() =>
        useHostStreamClientFor(
          knownHostEntries.get(mockLocalHostEntry.hostId) ?? null,
          null,
        ),
      );
      const first = result.current;
      expect(first).toBeInstanceOf(WsStreamClient);

      act(() => {
        useAuthStore
          .getState()
          .setSignedIn(profile, { userId: "u1", username: "U" }, []);
      });

      // RED before the fix: a new instance, the first one closed.
      await act(async () => {
        await Promise.resolve();
      });
      expect(result.current).toBe(first);
      expect(first?.isClosed()).toBe(false);
    } finally {
      useAuthStore.getState().setSignedOut();
    }
  });

  it("replaces a client that closes while its host identity remains unchanged", async () => {
    globalClientRef.value = buildGlobalClient(true);
    const { result } = renderHook(() => useHostStreamClientFor(TARGET_B, null));
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);

    act(() => {
      first?.close("unexpected-terminal-close");
    });

    await waitFor(() => {
      expect(result.current).toBeInstanceOf(WsStreamClient);
      expect(result.current).not.toBe(first);
      expect(result.current?.isClosed()).toBe(false);
    });
  });

  it("keeps the same stream client across a byte-identical directory re-emit (benign onLocalHostChange churn)", () => {
    // Regression for the silent chat-freeze: every `onLocalHostChange`
    // rebuilds `localEntry` and (on desktop) crosses the IPC bridge as a fresh
    // object, so even an unchanged host arrives as a NEW entry reference.
    // The memo must key on transport VALUE, not entry identity, or it tears the
    // socket down and the chat session is left holding a closed WsStreamClient.
    const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
    globalClientRef.value = buildGlobalClient(true);
    const { result, rerender } = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: { ...TARGET_B } } },
    );
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);

    // A distinct object with byte-for-byte identical connection details.
    rerender({ target: { ...TARGET_B } });

    expect(result.current).toBe(first);
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it("does not rebuild when the request context object rotates for the same user", () => {
    // Credential-lease rotation swaps the `RequestContext` object but keeps the
    // same user. The live `bearer` closure re-reads the new token on the next
    // (re)connect, so the client must NOT be rebuilt - rebuilding would close
    // the active chat socket on every token refresh.
    const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
    const globalClient = buildGlobalClient(true);
    globalClientRef.value = globalClient;
    const { result, rerender } = renderHook(
      ({ target }) => useHostStreamClientFor(target, null),
      { initialProps: { target: TARGET_B } },
    );
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);

    globalClient.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-2",
      }),
    );
    rerender({ target: TARGET_B });

    expect(result.current).toBe(first);
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it("threads a stable auth revalidator without churning the client, and rebuilds when it changes", () => {
    const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
    globalClientRef.value = buildGlobalClient(true);
    const authA: StreamAuthRevalidator = {
      revalidateForReconnect: () => Promise.resolve("rotated"),
    };
    const { result, rerender } = renderHook(
      ({ auth }) => useHostStreamClientFor(TARGET_B, auth),
      { initialProps: { auth: authA } },
    );
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);

    // A stable revalidator (the production case - `useStreamAuthRevalidator`
    // returns a referentially stable object) must keep the same client.
    rerender({ auth: authA });
    expect(result.current).toBe(first);
    expect(closeSpy).not.toHaveBeenCalled();

    // A genuinely different revalidator identity rebuilds (and closes the old).
    const authB: StreamAuthRevalidator = {
      revalidateForReconnect: () => Promise.resolve("rotated"),
    };
    rerender({ auth: authB });
    expect(result.current).not.toBe(first);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy.mock.contexts[0]).toBe(first);
  });
});

describe("a live stream on a transient host client", () => {
  const teamOwner = {
    kind: "team",
    id: "team-a",
    name: "Alpha",
  } as const satisfies HostOwnerPrincipal;
  const base = routingRemoteEntry("live-stream-host", null);
  /** The registry's row, whose version is the status's `appVersion`. */
  function teamHostAt(appVersion: string): RemoteHostDirectoryEntry {
    return {
      ...base,
      version: appVersion,
      remoteStatus: { ...base.remoteStatus, appVersion },
      owner: teamOwner,
    };
  }
  const TEAM_HOST = teamHostAt("2.0.0");

  /** One remote transport per build, with every stream opened on it. */
  let transports: Array<{
    readonly session: ControllableSession;
    readonly streams: FakeStreamSession[];
  }> = [];

  beforeEach(() => {
    transports = [];
    globalClientRef.value = buildGlobalClient(true);
    mocks.createRemoteHostTransport.mockImplementation(() => {
      const streams: FakeStreamSession[] = [];
      const session = Object.assign(controllableSession(), {
        subscribeWithParamsProvider: () => {
          const stream = new FakeStreamSession();
          streams.push(stream);
          stream.emitStatus("open");
          return stream;
        },
      });
      transports.push({ session, streams });
      return { session, streamClient: new RemoteStreamClient(session) };
    });
  });

  afterEach(() => {
    cleanup();
    globalClientRef.value = null;
    resetHostStreamClientCacheForTest();
    mocks.createRemoteHostTransport.mockReset();
    useAuthStore.getState().setSignedOut();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /**
   * The only surface on its host, subscribed for as long as it holds the
   * binding. Keyed on the binding, as the draft mirror and the file assets
   * are, so a new binding object for the same client resubscribes too.
   */
  function renderSubscriber(
    target: HostDirectoryEntry,
    reactStrictMode: boolean,
  ) {
    return renderHook(
      (props: { readonly target: HostDirectoryEntry | null }) => {
        const binding = useHostStreamClientBindingFor(props.target, null);
        useEffect(() => {
          if (binding === null) return;
          const stream = binding.client.subscribe("worktree.changed", {});
          return () => stream.close();
        }, [binding]);
        return binding;
      },
      { initialProps: { target }, reactStrictMode },
    );
  }

  /** Each transport's releases, then the streams opened on it that are closed. */
  function ledger(): Array<{
    readonly releases: number;
    readonly streamsClosed: readonly boolean[];
  }> {
    return transports.map(({ session, streams }) => ({
      releases: session.closeCalls,
      streamsClosed: streams.map((stream) => stream.closed),
    }));
  }

  const LIVE = { releases: 0, streamsClosed: [false] };
  const RELEASED = { releases: 1, streamsClosed: [true] };

  it.each<{ readonly field: string; readonly next: RemoteHostDirectoryEntry }>([
    { field: "appVersion", next: teamHostAt("2.1.0") },
    {
      field: "owner's name",
      next: { ...TEAM_HOST, owner: { ...teamOwner, name: "Renamed" } },
    },
    {
      field: "sandbox presence",
      next: { ...TEAM_HOST, sandbox: sandboxFacts(null) },
    },
  ])("stays open when only the host's $field changes", ({ next }) => {
    const surface = renderSubscriber(TEAM_HOST, false);
    const binding = surface.result.current;
    expect(ledger()).toEqual([LIVE]);

    surface.rerender({ target: next });

    expect(surface.result.current).toBe(binding);
    expect(ledger()).toEqual([LIVE]);

    surface.unmount();
    expect(ledger()).toEqual([RELEASED]);
  });

  it("stays open on a local host whose version changes at the same address", () => {
    const streams: FakeStreamSession[] = [];
    vi.spyOn(WsStreamClient.prototype, "subscribe").mockImplementation(() => {
      const stream = new FakeStreamSession();
      streams.push(stream);
      return stream;
    });
    const surface = renderSubscriber(TARGET_B, false);
    const client = surface.result.current?.client;

    surface.rerender({ target: { ...TARGET_B, version: "2.1.0" } });

    expect(surface.result.current?.client).toBe(client);
    expect(client?.isClosed()).toBe(false);
    expect(streams.map((stream) => stream.closed)).toEqual([false]);
  });

  it("stays open on a remote host when the cloud capability comes back", () => {
    const profile = { userId: "u1", userName: "U", email: "u@example.com" };
    const context = { userId: "u1", username: "U" };
    useAuthStore.getState().setUnverifiedSession(profile, context);
    renderSubscriber(TEAM_HOST, false);

    act(() => {
      useAuthStore.getState().setSignedIn(profile, context, []);
    });

    expect(ledger()).toEqual([LIVE]);
  });

  it.each<{ readonly field: string; readonly next: RemoteHostDirectoryEntry }>([
    {
      field: "owner's id",
      next: { ...TEAM_HOST, owner: { ...teamOwner, id: "team-b" } },
    },
    {
      field: "owner's kind",
      next: { ...TEAM_HOST, owner: { kind: "user", id: teamOwner.id } },
    },
    { field: "public key", next: { ...TEAM_HOST, publicKey: "rotated-key" } },
    {
      field: "relay address",
      next: { ...TEAM_HOST, websocketUrl: "wss://relay.invalid/moved" },
    },
    { field: "id", next: { ...TEAM_HOST, hostId: "another-host" } },
  ])("reopens on a new client when the host's $field changes", ({ next }) => {
    const surface = renderSubscriber(TEAM_HOST, false);

    surface.rerender({ target: next });
    expect(ledger()).toEqual([RELEASED, LIVE]);

    surface.unmount();
    expect(ledger()).toEqual([RELEASED, RELEASED]);
  });

  it("rebinds mounted subscribers once when both keys return at a higher registration", async ({
    onTestFinished,
  }) => {
    onTestFinished(clearRegistrations);
    const userId = globalClientRef.value?.getRequestContextUserId();
    if (!userId) throw new Error("expected the mounted user's request context");
    const authority = {
      userId,
      signal: new AbortController().signal,
      canAccess: () => true,
    };
    const registry = hostRegistryUrl("http://localhost:5005");
    const registrationScope = {
      store: memoryRegistrations,
      registry,
      authority,
    };
    const observe = async (registrationRevision: string) => {
      const row = { ...TEAM_HOST, registrationRevision, registrationScope };
      const observation = await applyDirectoryRegistrations(
        registry,
        [
          {
            hostId: row.hostId,
            publicKey: row.publicKey,
            pqPublicKey: row.pqPublicKey,
            registrationRevision,
            owner: teamOwner,
            displayName: row.label,
            platform: null,
            kind: "personal",
            createdAt: "2026-01-01T00:00:00Z",
            updatePolicy: "manual",
            status: row.remoteStatus,
          },
        ],
        { authority, current: () => true, info: () => undefined },
      );
      expect(observation.hosts).toHaveLength(1);
      return row;
    };
    const first = await observe("7");
    const left = renderSubscriber(first, false);
    const right = renderSubscriber(first, false);
    const original = left.result.current;
    expect(ledger()).toEqual([{ releases: 0, streamsClosed: [false, false] }]);

    const restored = await observe("12");
    left.rerender({ target: restored });
    expect(left.result.current?.client).not.toBe(original?.client);
    expect(left.result.current?.transportKey).not.toBe(original?.transportKey);
    expect(ledger()).toEqual([
      { releases: 0, streamsClosed: [true, false] },
      LIVE,
    ]);
    right.rerender({ target: restored });
    act(() => {
      globalClientRef.value?.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "refreshed",
        }),
      );
    });
    left.rerender({ target: await observe("12") });
    expect(right.result.current?.client).toBe(left.result.current?.client);
    expect(ledger()).toEqual([
      { releases: 1, streamsClosed: [true, true] },
      { releases: 0, streamsClosed: [false, false] },
    ]);
    expect(mocks.createRemoteHostTransport.mock.lastCall).toMatchObject([
      {
        hostId: first.hostId,
        registration: { owner: teamOwner, registrationRevision: "12" },
      },
    ]);
  });

  it("replaces an active keyless binding with a hybrid transport when the directory learns K", () => {
    const opened: Array<
      CreateRemoteTransportOptions<HostRpcRegistry, HostStreamRpcRegistry>
    > = [];
    mocks.createRemoteHostTransport.mockImplementation(
      (
        options: CreateRemoteTransportOptions<
          HostRpcRegistry,
          HostStreamRpcRegistry
        >,
      ) => {
        opened.push(options);
        const streams: FakeStreamSession[] = [];
        const session = Object.assign(controllableSession(), {
          subscribeWithParamsProvider: () => {
            const stream = new FakeStreamSession();
            streams.push(stream);
            stream.emitStatus("open");
            return stream;
          },
        });
        transports.push({ session, streams });
        return { session, streamClient: new RemoteStreamClient(session) };
      },
    );
    const key = pqKeyWire("renderer-learns-k");
    const keylessRow = { ...TEAM_HOST, pqPublicKey: null };
    const keyedRow = { ...TEAM_HOST, pqPublicKey: key };
    const surface = renderSubscriber(keylessRow, false);

    expect(opened).toHaveLength(1);
    expect(opened[0]?.hostPqPublicKey).toBeNull();
    expect(ledger()).toEqual([LIVE]);

    surface.rerender({ target: keyedRow });

    expect(opened).toHaveLength(2);
    expect(opened[1]?.hostPqPublicKey).toBe(key);
    expect(ledger()).toEqual([RELEASED, LIVE]);
    surface.unmount();
    expect(ledger()).toEqual([RELEASED, RELEASED]);
  });

  it("closes at sign-out, and reopens for the next person to sign in", () => {
    const surface = renderSubscriber(TEAM_HOST, false);

    act(() => {
      globalClientRef.value?.setRequestContext(null);
    });
    expect(surface.result.current).toBeNull();
    expect(ledger()).toEqual([RELEASED]);

    act(() => {
      globalClientRef.value?.setRequestContext(
        createRequestContextFixture({ origin: "renderer" }),
      );
    });
    expect(ledger()).toEqual([RELEASED, LIVE]);

    surface.unmount();
    expect(ledger()).toEqual([RELEASED, RELEASED]);
  });

  it("reopens as the other person when the signed-in user changes", () => {
    renderSubscriber(TEAM_HOST, false);

    act(() => {
      globalClientRef.value?.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          identity: {
            userId: "another-user",
            username: "another",
            providerHandle: null,
          },
        }),
      );
    });

    expect(ledger()).toEqual([RELEASED, LIVE]);
  });

  it("closes when the host has no address, and reopens when it has one again", () => {
    const surface = renderSubscriber(TEAM_HOST, false);

    surface.rerender({ target: { ...TEAM_HOST, websocketUrl: null } });
    expect(surface.result.current).toBeNull();
    expect(ledger()).toEqual([RELEASED]);

    surface.rerender({ target: TEAM_HOST });
    expect(ledger()).toEqual([RELEASED, LIVE]);
  });

  it("retries a closed client at once when the host's version changes, without waiting out the backoff", () => {
    vi.useFakeTimers();
    const surface = renderSubscriber(TEAM_HOST, false);
    act(() => transports[0].session.emitClosed());
    expect(transports).toHaveLength(2);
    act(() => transports[1].session.emitClosed());
    expect(transports).toHaveLength(2);

    surface.rerender({ target: teamHostAt("2.1.0") });
    expect(ledger()).toEqual([RELEASED, RELEASED, LIVE]);

    // The paced rebuild it overtook finds a live client and leaves it.
    void act(() => vi.advanceTimersByTime(60_000));
    expect(ledger()).toEqual([RELEASED, RELEASED, LIVE]);
  });

  it("holds one reference under StrictMode, kept across a metadata change and returned at unmount", () => {
    const surface = renderSubscriber(TEAM_HOST, true);
    const live = ledger().filter((transport) => transport.releases === 0);
    expect(live).toHaveLength(1);
    const built = transports.length;

    surface.rerender({ target: teamHostAt("2.1.0") });
    expect(transports).toHaveLength(built);
    expect(
      ledger().filter((transport) => transport.releases === 0),
    ).toHaveLength(1);

    surface.unmount();
    expect(ledger().map((transport) => transport.releases)).toEqual(
      transports.map(() => 1),
    );
  });

  it("keeps a pinned client open past an unmount that follows a metadata change", () => {
    const surface = renderSubscriber(TEAM_HOST, false);
    const binding = surface.result.current;
    if (binding === null) throw new Error("the surface has no binding");
    binding.pin();
    surface.rerender({ target: teamHostAt("2.1.0") });

    surface.unmount();
    expect(transports[0].session.closeCalls).toBe(0);

    binding.unpin();
    expect(transports[0].session.closeCalls).toBe(1);
  });
});
