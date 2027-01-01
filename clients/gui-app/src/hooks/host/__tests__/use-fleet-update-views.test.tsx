import { keylessSessionPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { IRemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import {
  acquireRemoteSession,
  resetRemoteSessionReadinessListenersForTest,
  retireAllRemoteSessions,
  type RemoteSessionAcquirePolicy,
  type RemoteSessionIdentity,
} from "@traycer-clients/shared/host-transport/remote/index";
import { useFleetUpdateViews } from "@/hooks/host/use-fleet-update-views";
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";

// Exercise real session borrowing with fake transports. Settings relies on
// the host ID lookup here to keep observations separate across rows.

interface FakeSession extends IRemoteSession<
  VersionedRpcRegistry,
  VersionedStreamRpcRegistry
> {
  statusResponse: Record<string, unknown>;
  statusCalls: number;
}

function fakeSession(): FakeSession {
  const session: FakeSession = {
    statusCalls: 0,
    statusResponse: { outcome: "kind-none" },
    start: vi.fn(),
    isClosed: () => false,
    isReady: () => true,
    noiseSuite: () => 1,
    // Structural member: this fake models readiness, never silence.
    isSilentFor: () => false,
    sendUnary: ((method: string) => {
      session.statusCalls += 1;
      if (method !== "host.status") {
        return Promise.reject(
          new Error(`not exercised by this test: ${method}`),
        );
      }
      return Promise.resolve(session.statusResponse);
    }) as FakeSession["sendUnary"],
    forceReconnect: vi.fn(),
    redialIfWaiting: vi.fn(),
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
    onClosed: () => () => undefined,
    subscribeAvailabilityRecovered: () => () => undefined,
    subscribeReadinessLost: () => () => undefined,
    isHostAttached: () => true,
    subscribeHostAttached: () => () => undefined,
    // This suite reads `host.status` through the borrow surface and never
    // negotiates a method, so the capability accessors answer inert defaults.
    getMethodSupport: () => "supported",
    getMethodSchemaVersion: () => ({ major: 1, minor: 0 }),
    subscribeMethodSupport: () => () => undefined,
    terminalFatal: () => null,
    close: () => undefined,
  };
  return session;
}

// Fleet-view reads borrow sessions; they never consult sweep eligibility, so
// one sweep-eligible policy serves every acquire these tests make.
const FLEET_TEST_POLICY: RemoteSessionAcquirePolicy = {
  proactiveWakeEligible: true,
};

function remoteIdentity(hostId: string): RemoteSessionIdentity {
  return {
    context: null,
    ...keylessSessionPq,
    hostId,
    userId: "user-1",
    hostPublicKey: "11".repeat(32),
    relayAttachUrl: `wss://relay.test/attach-${hostId}`,
    authRecovery: "revalidate",
    authEpoch: "lease-1",
    openAuth: "session-grant-or-sign-in",
    localGeneration: "",
  };
}

function idleStatus(version: string) {
  return {
    ready: true,
    hostVersion: version,
    protocolVersion: { major: 1, minor: 3 },
    busy: false,
    busySessionCount: 0,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: { kind: "none" },
    updateTransaction: { recordSchemaVersion: 2, authority: "attempt" },
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
  };
}

function downloadingStatus(targetVersion: string) {
  return {
    ...idleStatus("1.5.0"),
    updateOperation: {
      kind: "attempt",
      attemptId: `attempt-${targetVersion}`,
      generation: 1,
      sequence: 1,
      targetVersion,
      trigger: "manual",
      phase: "downloading",
      execution: "active",
      continuation: null,
      progress: null,
      liveness: "active",
      livenessCause: null,
      busySessionCount: null,
      busyBreakdown: null,
      error: null,
    },
  };
}

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

afterEach(() => {
  retireAllRemoteSessions();
  resetRemoteSessionReadinessListenersForTest();
});

describe("useFleetUpdateViews — per-host isolation (Ticket 06 subject F)", () => {
  it("host B's projected view is unaffected while host A is actively updating, and BOTH change independently (positive controls both ways)", async () => {
    const hostA = "host-a";
    const hostB = "host-b";
    const sessionA = fakeSession();
    const sessionB = fakeSession();
    sessionA.statusResponse = downloadingStatus("2.1.0");
    sessionB.statusResponse = idleStatus("1.5.0");
    // Borrowing requires a live owner. A lingering session with no owners
    // is ineligible.
    const ownerA = acquireRemoteSession(
      remoteIdentity(hostA),
      FLEET_TEST_POLICY,
      () => sessionA,
    );
    const ownerB = acquireRemoteSession(
      remoteIdentity(hostB),
      FLEET_TEST_POLICY,
      () => sessionB,
    );

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useFleetUpdateViews([hostA, hostB]), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });

    await waitFor(() => {
      expect(result.current(hostA).kind).toBe("downloading");
    });
    expect(result.current(hostB).kind).toBe("idle");

    // Change each host independently to expose aliased observations.
    sessionB.statusResponse = downloadingStatus("3.0.0");
    await queryClient.invalidateQueries();
    await waitFor(() => {
      expect(result.current(hostB).kind).toBe("downloading");
    });
    expect(result.current(hostA).kind).toBe("downloading");
    expect(result.current(hostA).targetVersion).toBe("2.1.0");
    expect(result.current(hostB).targetVersion).toBe("3.0.0");

    sessionA.statusResponse = idleStatus("1.5.0");
    await queryClient.invalidateQueries();
    await waitFor(() => {
      expect(result.current(hostA).kind).toBe("idle");
    });
    expect(result.current(hostB).kind).toBe("downloading");

    ownerA.close();
    ownerB.close();
  });

  it("a host with NO borrowable session projects unknown regardless of a sibling host's state - absence never borrows a connection", async () => {
    const hostA = "host-a";
    const hostNoSession = "host-quiet";
    const sessionA = fakeSession();
    sessionA.statusResponse = downloadingStatus("2.1.0");
    const ownerA = acquireRemoteSession(
      remoteIdentity(hostA),
      FLEET_TEST_POLICY,
      () => sessionA,
    );

    const queryClient = makeQueryClient();
    const { result } = renderHook(
      () => useFleetUpdateViews([hostA, hostNoSession]),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );

    await waitFor(() => {
      expect(result.current(hostA).kind).toBe("downloading");
    });
    expect(result.current(hostNoSession).kind).toBe("unknown");
    // Borrowing has no factory to dial the quiet host. Confirm the sweep
    // still ran by checking the owned session.
    expect(sessionA.statusCalls).toBeGreaterThan(0);

    ownerA.close();
  });
});

// Share canonical status reads without fast-polling idle hosts when
// another host becomes active.
describe("useFleetUpdateViews — per-host cadence (G3a)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("an ACTIVE host polls at the 2s cadence while an IDLE sibling stays on the 60s cadence — asserted by COUNT, not by reading the interval", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const hostA = "host-active";
    const hostB = "host-idle";
    const sessionA = fakeSession();
    const sessionB = fakeSession();
    sessionA.statusResponse = downloadingStatus("2.1.0");
    sessionB.statusResponse = idleStatus("1.5.0");
    const ownerA = acquireRemoteSession(
      remoteIdentity(hostA),
      FLEET_TEST_POLICY,
      () => sessionA,
    );
    const ownerB = acquireRemoteSession(
      remoteIdentity(hostB),
      FLEET_TEST_POLICY,
      () => sessionB,
    );

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useFleetUpdateViews([hostA, hostB]), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });

    await waitFor(() => {
      expect(result.current(hostA).kind).toBe("downloading");
      expect(result.current(hostB).kind).toBe("idle");
    });
    const callsAAfterFirst = sessionA.statusCalls;
    const callsBAfterFirst = sessionB.statusCalls;

    // 10 seconds: the active cadence (2s) should fire ~5 more times; the idle
    // cadence (60s) should not have fired again at all.
    await vi.advanceTimersByTimeAsync(10_000);

    expect(sessionA.statusCalls).toBeGreaterThan(callsAAfterFirst);
    expect(sessionB.statusCalls).toBe(callsBAfterFirst);

    ownerA.close();
    ownerB.close();
  });
});

describe("useFleetUpdateViews — coalescing with the canonical host.status cache (G3b)", () => {
  it("a FRESH canonical host.status cache entry serves the host's observation WITHOUT issuing a borrowed read", async () => {
    const hostId = "host-canonical";
    const session = fakeSession();
    // Use a different version so an unintended borrow is visible.
    session.statusResponse = downloadingStatus("9.9.9");
    const owner = acquireRemoteSession(
      remoteIdentity(hostId),
      FLEET_TEST_POLICY,
      () => session,
    );

    const queryClient = makeQueryClient();
    queryClient.setQueryData(
      hostQueryKeys.method<HostRpcRegistry, "host.status">(
        hostId,
        "host.status",
        {},
      ),
      idleStatus("1.5.0"),
    );

    const { result } = renderHook(() => useFleetUpdateViews([hostId]), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });

    await waitFor(() => {
      expect(result.current(hostId).kind).toBe("idle");
    });
    expect(result.current(hostId).kind).not.toBe("downloading");
    expect(session.statusCalls).toBe(0);

    owner.close();
  });

  it("a STALE/absent canonical entry falls through to the borrow, exactly as before coalescing existed", async () => {
    const hostId = "host-canonical-stale";
    const session = fakeSession();
    session.statusResponse = downloadingStatus("2.1.0");
    const owner = acquireRemoteSession(
      remoteIdentity(hostId),
      FLEET_TEST_POLICY,
      () => session,
    );

    // Start without a canonical status entry.
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useFleetUpdateViews([hostId]), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });

    await waitFor(() => {
      expect(result.current(hostId).kind).toBe("downloading");
    });
    expect(session.statusCalls).toBeGreaterThan(0);

    owner.close();
  });
});

describe("useFleetUpdateViews — global concurrency across real per-host queries (G3c)", () => {
  // All ten queries mount together, so check completion here. The separate
  // fleet-read-gate.test.ts staggers arrivals around handoff and measures
  // the peak of four independently. The gate's own counter could undercount
  // concurrent reads if a new arrival took a slot during handoff.
  it("ten hosts reading concurrently through the shared fleet gate all resolve, with none starved indefinitely", async () => {
    const hostIds = Array.from(
      { length: 10 },
      (_, index) => `fleet-host-${index}`,
    );
    const owners = hostIds.map((hostId) => {
      const session = fakeSession();
      session.statusResponse = idleStatus("1.5.0");
      return acquireRemoteSession(
        remoteIdentity(hostId),
        FLEET_TEST_POLICY,
        () => session,
      );
    });

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useFleetUpdateViews(hostIds), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });

    await waitFor(
      () => {
        for (const hostId of hostIds) {
          expect(result.current(hostId).kind).toBe("idle");
        }
      },
      { timeout: 5_000 },
    );

    owners.forEach((owner) => {
      owner.close();
    });
  });
});

describe("useFleetUpdateViews — retention across a declined read (G3e)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a host whose read DECLINES keeps its previous observation rather than vanishing — and once stale, retains the phase through the SAME qualified-unknown mechanism as the direct projection", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const hostId = "host-retained";
    const session = fakeSession();
    session.statusResponse = downloadingStatus("2.1.0");
    let declining = false;
    const originalSendUnary = session.sendUnary.bind(session);
    session.sendUnary = ((...args: Parameters<typeof originalSendUnary>) => {
      if (declining) {
        return Promise.reject(new Error("session closed underneath the read"));
      }
      return originalSendUnary(...args);
    }) as typeof originalSendUnary;
    const owner = acquireRemoteSession(
      remoteIdentity(hostId),
      FLEET_TEST_POLICY,
      () => session,
    );

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useFleetUpdateViews([hostId]), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });

    await waitFor(() => {
      expect(result.current(hostId).kind).toBe("downloading");
      expect(result.current(hostId).attemptId).toBe("attempt-2.1.0");
    });

    declining = true;
    // Active cadence is 2s; the freshness deadline is 2.5x that (5s). Advance
    // past BOTH so the retained observation goes stale.
    await vi.advanceTimersByTimeAsync(6_000);

    await waitFor(() => {
      expect(result.current(hostId).kind).toBe("unknown");
    });
    // A declined read must retain the last known phase and target.
    expect(result.current(hostId).lastKnownKind).toBe("downloading");
    expect(result.current(hostId).targetVersion).toBe("2.1.0");
    expect(result.current(hostId).attemptId).toBe("attempt-2.1.0");

    owner.close();
  });
});
