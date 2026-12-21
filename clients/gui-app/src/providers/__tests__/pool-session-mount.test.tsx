import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type {
  SchemaVersion,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  acquireRemoteSession,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import type { IRemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  openPoolSessionIfNeeded,
  recoverPoolSession,
} from "@/lib/host/pool-session-opener";
import { useAuthStore } from "@/stores/auth/auth-store";
import { PoolSessionMount } from "@/providers/pool-session-mount";

const surface = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/lib/host", () => ({
  useHostClient: (): HostClient<HostRpcRegistry> => {
    if (surface.client === null) throw new Error("no host client");
    return surface.client;
  },
}));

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
  });
}

beforeEach(() => {
  statusRequests = 0;
  client = newClient();
  surface.client = client;
  signIn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  retireAllRemoteSessions();
  useAuthStore.getState().setSignedOut();
  surface.client = null;
});

function buildFakePoolSession(closedState: { closed: boolean }): {
  readonly session: IRemoteSession<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  >;
  readonly redialReasons: string[];
} {
  const redialReasons: string[] = [];
  const methodSchemaVersion: SchemaVersion = { major: 1, minor: 0 };
  const unused = (): never => {
    throw new Error("not exercised by pool-session-mount tests");
  };
  const noop = (): (() => void) => () => undefined;
  const session: IRemoteSession<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  > = {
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
    onClosed: noop,
    subscribeAvailabilityRecovered: noop,
    subscribeReadinessLost: noop,
    subscribeHostAttached: noop,
    getMethodSupport: () => "supported",
    getMethodSchemaVersion: () => methodSchemaVersion,
    subscribeMethodSupport: noop,
    terminalFatal: () => null,
    close: () => {
      closedState.closed = true;
    },
  };
  return { session, redialReasons };
}

function acquireFakePoolSession(closedState: { closed: boolean }): {
  readonly redialReasons: string[];
  readonly release: () => void;
} {
  const { session, redialReasons } = buildFakePoolSession(closedState);
  const handle = acquireRemoteSession(
    {
      hostId: POOL_HOST_ID,
      userId: "pool-user",
      hostPublicKey: "pool-key",
      hostPqPublicKey: null,
      relayAttachUrl: "wss://pool.test/v1/session",
      authRecovery: "revalidate",
      authEpoch: "lease-pool-user",
      openAuth: "session-grant-or-sign-in",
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

  it("re-opens the pool when auth recovers from unverified to signed-in with the same context", async () => {
    const context = freshContext();
    client.setRequestContext(context);
    render(<PoolSessionMount />);
    await act(() => Promise.resolve());
    expect(statusRequests).toBe(1);

    act(() => {
      useAuthStore
        .getState()
        .setUnverifiedSession(
          { userId: "pool-user", userName: "Pool", email: "pool@example.com" },
          { userId: "pool-user", username: "Pool" },
        );
    });
    expect(statusRequests).toBe(1);

    act(() => {
      signIn();
    });
    expect(statusRequests).toBe(2);
  });

  it("wakes an open pool session on online reconnect without duplicating host.status, and re-opens when the held session closed terminally", async () => {
    vi.useFakeTimers();
    const context = freshContext();
    client.setRequestContext(context);
    const closedState = { closed: false };
    const acquired = acquireFakePoolSession(closedState);

    render(<PoolSessionMount />);
    await act(() => Promise.resolve());
    expect(statusRequests).toBe(1);

    // While an open session exists, `online` pokes its reconnect backoff
    // instead of starting a second dial.
    act(() => {
      window.dispatchEvent(new Event("online"));
      vi.advanceTimersByTime(300);
    });
    expect(acquired.redialReasons).toEqual(["wake-reconnect"]);
    expect(statusRequests).toBe(1);

    // Once the held session closes terminally underneath the holder, `online`
    // sees no open session and re-opens the pool.
    closedState.closed = true;
    act(() => {
      window.dispatchEvent(new Event("online"));
      vi.advanceTimersByTime(300);
    });
    expect(statusRequests).toBe(2);
    acquired.release();
  });

  it("skips recovery when the pool refused this app version", () => {
    const context = freshContext();
    client.setRequestContext(context);
    const closedState = { closed: false };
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
