import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  acquireRemoteSession,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import type {
  CreatePoolTransportOptions,
  IRemoteSession,
} from "@traycer-clients/shared/host-transport/remote/index";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { buildRuntimeHostMessenger } from "@/lib/host/host-messenger";
import {
  openPoolSessionIfNeeded,
  recoverPoolSession,
} from "@/lib/host/pool-session-opener";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { PoolSessionMount } from "@/providers/pool-session-mount";
import { inertHostTokenSource } from "../../../__tests__/create-fake-runner-host";

interface FakePoolTransport {
  readonly session: IRemoteSession<HostRpcRegistry, HostStreamRpcRegistry>;
  readonly messenger: IHostMessenger<HostRpcRegistry>;
}

const surface = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  poolTransportFactory: null as (() => FakePoolTransport) | null,
}));

vi.mock("@/lib/host", () => ({
  useHostClient: (): HostClient<HostRpcRegistry> => {
    if (surface.client === null) throw new Error("no host client");
    return surface.client;
  },
}));

vi.mock("@traycer-clients/shared/host-transport/remote/index", async (orig) => {
  const actual =
    await orig<
      typeof import("@traycer-clients/shared/host-transport/remote/index")
    >();
  return {
    ...actual,
    createPoolHostTransport: (
      options: CreatePoolTransportOptions<
        HostRpcRegistry,
        HostStreamRpcRegistry
      >,
    ) => {
      if (surface.poolTransportFactory !== null) {
        return surface.poolTransportFactory();
      }
      return actual.createPoolHostTransport(options);
    },
  };
});

/**
 * The mount opens the pool's session with one `host.status`. A same-user fresh
 * request context retires that session while the client, the user and the
 * authorization all stay equal, so the mount sends again for each fresh
 * context, and only for one.
 */

settleProcessHostRpcTierPlan(poolEntry);

let statusRequests = 0;
let client: HostClient<HostRpcRegistry>;

function newClient(): HostClient<HostRpcRegistry> {
  return new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-pool-mount",
      handlers: {
        "host.status": () => {
          statusRequests += 1;
          return Promise.reject(new Error("the pool is not answering"));
        },
      },
    }),
    findHostById: (hostId) => (hostId === poolEntry.hostId ? poolEntry : null),
  });
}

function signIn(): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "pool-user", userName: "Pool", email: "pool@example.com" },
      { userId: "pool-user", username: "Pool" },
      [],
    );
}

function freshContext() {
  return createRequestContextFixture({
    origin: "renderer",
    bearerToken: "tok",
    identity: {
      userId: "pool-user",
      username: "Pool",
      providerHandle: null,
    },
  });
}

function buildMockRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
}

beforeEach(() => {
  statusRequests = 0;
  client = newClient();
  surface.client = client;
  surface.poolTransportFactory = null;
  signIn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  retireAllRemoteSessions();
  useAuthStore.getState().setSignedOut();
  surface.client = null;
  surface.poolTransportFactory = null;
});

function buildFakePoolSession(closedState: {
  closed: boolean;
  fatal: FatalErrorDetails | null;
}): {
  readonly session: IRemoteSession<HostRpcRegistry, HostStreamRpcRegistry>;
  readonly redialReasons: string[];
  readonly fireClosed: (fatal: FatalErrorDetails | null) => void;
} {
  const redialReasons: string[] = [];
  const closedListeners = new Set<() => void>();
  const methodSchemaVersion: SchemaVersion = { major: 1, minor: 0 };
  const unused = (): never => {
    throw new Error("not exercised by pool-session-mount tests");
  };
  const noop = (): (() => void) => () => undefined;
  const session: IRemoteSession<HostRpcRegistry, HostStreamRpcRegistry> = {
    start: () => undefined,
    isClosed: () => closedState.closed,
    isReady: () => false,
    noiseSuite: () => null,
    isHostAttached: () => false,
    isSilentFor: () => false,
    sendUnary: unused,
    subscribe: unused,
    subscribeAtVersion: unused,
    subscribeWithParamsProvider: unused,
    subscribeWithParamsProviderAtVersion: unused,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    wake: () => undefined,
    forceReconnect: () => undefined,
    redialIfWaiting: (reason) => {
      redialReasons.push(reason);
    },
    onClosed: (listener) => {
      closedListeners.add(listener);
      return () => {
        closedListeners.delete(listener);
      };
    },
    subscribeAvailabilityRecovered: noop,
    subscribeReadinessLost: noop,
    subscribeHostAttached: noop,
    getMethodSupport: () => "supported",
    getMethodSchemaVersion: () => methodSchemaVersion,
    subscribeMethodSupport: noop,
    terminalFatal: () => closedState.fatal,
    close: () => {
      closedState.closed = true;
    },
  };
  return {
    session,
    redialReasons,
    fireClosed: (fatal) => {
      closedState.fatal = fatal;
      closedState.closed = true;
      for (const listener of [...closedListeners]) {
        listener();
      }
    },
  };
}

function acquireFakePoolSession(closedState: {
  closed: boolean;
  fatal: FatalErrorDetails | null;
}): { readonly redialReasons: string[]; readonly release: () => void } {
  const { session, redialReasons } = buildFakePoolSession(closedState);
  const handle = acquireRemoteSession(
    {
      context: null,
      hostId: POOL_HOST_ID,
      userId: "pool-user",
      hostPublicKey: "",
      hostPqPublicKey: null,
      relayAttachUrl: poolEntry.websocketUrl ?? "wss://pool.test/v1/session",
      authRecovery: "revalidate",
      authEpoch: "lease-pool-user",
      openAuth: "pool-bearer",
      localGeneration: "",
    },
    { proactiveWakeEligible: true },
    () => session,
  );
  return {
    redialReasons,
    release: () => {
      handle.close();
    },
  };
}

describe("<PoolSessionMount />", () => {
  it("opens the pool once for its context, sends again for each fresh context of the same user, and not for the same one", async () => {
    const first = freshContext();
    client.setRequestContext(first);
    const view = render(<PoolSessionMount />);
    await act(() => Promise.resolve());
    expect(statusRequests).toBe(1);

    // A re-render and the same context again change nothing.
    view.rerender(<PoolSessionMount />);
    act(() => {
      client.setRequestContext(first);
    });
    expect(statusRequests).toBe(1);

    // A fresh context of the same user, the client untouched: it retires the
    // pool's session, so the mount opens the new one.
    act(() => {
      client.setRequestContext(freshContext());
    });
    expect(statusRequests).toBe(2);
  });

  it("sends nothing without a context, and nothing once signed out", async () => {
    render(<PoolSessionMount />);
    await act(() => Promise.resolve());
    expect(statusRequests).toBe(0);

    act(() => {
      client.setRequestContext(freshContext());
    });
    expect(statusRequests).toBe(1);

    act(() => {
      useAuthStore.getState().setSignedOut();
      client.setRequestContext(freshContext());
    });
    expect(statusRequests).toBe(1);
  });

  it("deduplicates an early runtime-start open against a subtree requester mounting later for the same context", async () => {
    const context = freshContext();
    client.setRequestContext(context);
    openPoolSessionIfNeeded(client);
    expect(statusRequests).toBe(1);

    surface.client = client.createRequesterForHostId(POOL_HOST_ID);
    render(<PoolSessionMount />);
    await act(() => Promise.resolve());
    expect(statusRequests).toBe(1);
  });

  it("clears a kept 30s terminal UNAUTHORIZED refusal in RuntimeHostMessenger and re-dials on same-context unverified -> signed-in reauthorization", async () => {
    let poolTransportsBuilt = 0;
    let currentFireClosed: ((fatal: FatalErrorDetails | null) => void) | null =
      null;
    surface.poolTransportFactory = () => {
      poolTransportsBuilt += 1;
      const built = buildFakePoolSession({ closed: false, fatal: null });
      currentFireClosed = built.fireClosed;
      return {
        session: built.session,
        messenger: new MockHostMessenger<HostRpcRegistry>({
          registry: hostRpcRegistry,
          requestId: () => `req-pool-${String(poolTransportsBuilt)}`,
          handlers: {
            "host.status": () => {
              statusRequests += 1;
              return Promise.reject(new Error("pool dialing"));
            },
          },
        }),
      };
    };

    const runtimeMessenger = buildRuntimeHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      registrationOf: () => undefined,
      resolveTarget: (hostId) =>
        hostId === poolEntry.hostId ? poolEntry : null,
      confirmRowBeforeSignIn: () => Promise.resolve(),
      auth: null,
      authnBaseUrl: "https://authn.traycer.invalid",
      hostTokens: inertHostTokenSource(),
      credentialRenewal: null,
      requestId: () => "req-runtime",
      onRemoteAvailabilityRecovered: () => undefined,
      onRemoteSessionTerminal: () => undefined,
    });
    const realClient = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      messenger: runtimeMessenger.messenger,
      findHostById: (hostId) =>
        hostId === poolEntry.hostId ? poolEntry : null,
    });
    surface.client = realClient;

    try {
      const context = freshContext();
      realClient.setRequestContext(context);
      render(<PoolSessionMount />);
      await act(() => Promise.resolve());
      expect(poolTransportsBuilt).toBe(1);
      expect(statusRequests).toBe(1);

      // Simulate a terminal UNAUTHORIZED pool close, caching the 30s refusal
      // on RuntimeHostMessenger before auth demotes to unverified.
      act(() => {
        currentFireClosed?.({
          code: "UNAUTHORIZED",
          reason: "token expired",
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
        useAuthStore.getState().setUnverifiedSession(
          {
            userId: "pool-user",
            userName: "Pool",
            email: "pool@example.com",
          },
          { userId: "pool-user", username: "Pool" },
        );
      });

      // Promoting the same context back to signed-in inside the 30s refusal
      // TTL clears the kept refusal and builds a replacement pool transport.
      act(() => {
        signIn();
      });
      await act(() => Promise.resolve());
      expect(poolTransportsBuilt).toBe(2);
      expect(statusRequests).toBe(2);
    } finally {
      runtimeMessenger.dispose();
    }
  });

  it("recovers the pool on online, same-network OS resume, and network-path changes", async () => {
    vi.useFakeTimers();
    const runnerHost = buildMockRunnerHost();
    const context = freshContext();
    client.setRequestContext(context);
    const closedState: { closed: boolean; fatal: FatalErrorDetails | null } = {
      closed: false,
      fatal: null,
    };
    const acquired = acquireFakePoolSession(closedState);

    render(
      <RunnerHostContext.Provider value={runnerHost}>
        <PoolSessionMount />
      </RunnerHostContext.Provider>,
    );
    await act(() => Promise.resolve());
    expect(statusRequests).toBe(1);

    // While an open session exists, wake triggers poke its reconnect backoff
    // instead of starting a second dial.
    act(() => {
      window.dispatchEvent(new Event("online"));
      vi.advanceTimersByTime(300);
      runnerHost.emitSystemResumed({
        backgroundedForMs: 5_000,
        screenLocked: false,
      });
      runnerHost.emitNetworkPathChanged();
    });
    expect(acquired.redialReasons).toEqual([
      "wake-online",
      "wake-resume",
      "wake-network",
    ]);
    expect(statusRequests).toBe(1);

    // Once the held session closes terminally underneath the holder, a
    // same-network lid-open resume sees no open session and re-opens the pool.
    closedState.closed = true;
    act(() => {
      runnerHost.emitSystemResumed({
        backgroundedForMs: 5_000,
        screenLocked: false,
      });
    });
    expect(statusRequests).toBe(2);
    acquired.release();
  });

  it("skips recovery when the pool refused this app version", () => {
    const context = freshContext();
    client.setRequestContext(context);
    const closedState: { closed: boolean; fatal: FatalErrorDetails | null } = {
      closed: false,
      fatal: null,
    };
    const acquired = acquireFakePoolSession(closedState);
    poolSessionPresence.versionDoor(POOL_HOST_ID, "pool-user").refused({
      code: "INCOMPATIBLE",
      reason: "update app",
      incompatibleMethods: null,
      upgradeGuidance: {
        clientShouldUpgrade: true,
        hostShouldUpgrade: false,
      },
    });
    closedState.closed = true;

    recoverPoolSession(client, "user-retry");
    expect(statusRequests).toBe(0);

    acquired.release();
  });
});
