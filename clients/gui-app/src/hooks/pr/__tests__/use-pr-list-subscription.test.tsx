import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { PrSubscribeListForEpicServerFrame } from "@traycer/protocol/host/pr-schemas";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope,
  StreamCloseReason,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  WsStreamClient,
  type ParamsOf,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import { HOST_HAS_PQ_KEY_FATAL_CODE } from "@traycer/protocol/host-transport/remote/noise-channel";
import {
  acceptHostPqKeyForDial,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  acquireRemoteSession,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { RemoteStreamClient } from "@traycer-clients/shared/host-transport/remote/remote-stream-client";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import {
  usePrListSubscription,
  __resetPrListSubscriptionsForTesting,
} from "../use-pr-list-subscription";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { installHostUpdateGestureDirectory } from "@/hooks/host/__tests__/host-update-gesture-directory";
import { HOST_UPDATE_SKEW_COPY } from "@/lib/host/version-skew-copy";

const toast = vi.hoisted(() => vi.fn());

vi.mock("sonner", () => ({ toast }));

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

/**
 * Mock stream session for `pr.subscribeListForEpic`. Unlike git's status
 * stream, the PR list stream's frame fields ride directly on the envelope
 * (`prSubscribeListForEpicServerFrameSchema` is NOT nested under
 * `envelope.value`), so `emitFrame` spreads the frame straight onto the
 * envelope instead of wrapping it.
 */
class MockStreamSession implements IStreamSession {
  private serverFrameHandler: ServerFrameHandler | null = null;
  private statusChangeHandler: StatusChangeHandler | null = null;
  closed: boolean = false;

  onServerFrame(handler: ServerFrameHandler): void {
    this.serverFrameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusChangeHandler = handler;
  }

  // Captured rather than dropped: a refresh is only observable as a SENT
  // client frame, so without this a test cannot tell "sent a refresh" apart
  // from "silently did nothing".
  sentClientFrames: StreamFrameEnvelope[] = [];

  sendClientFrame(
    envelope: StreamFrameEnvelope,
    _binaryPayload: Uint8Array | null,
  ): void {
    this.sentClientFrames.push(envelope);
  }

  /** Never negotiates: this fake exercises no version-dependent path. */
  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return null;
  }

  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {
    // No-op for this test; reconnect is owned by the real StreamSession.
  }

  close(): void {
    this.closed = true;
    this.statusChangeHandler?.("closed", { kind: "caller" }, null, null);
  }

  emitFrame(frame: PrSubscribeListForEpicServerFrame): void {
    if (this.serverFrameHandler !== null) {
      const handler = this.serverFrameHandler;
      const envelope = { ...frame } satisfies StreamFrameEnvelope;
      handler(envelope, null);
    }
  }

  emitStatus(
    status: "connecting" | "open" | "reconnecting" | "closed",
    reason: StreamCloseReason | null,
  ): void {
    this.statusChangeHandler?.(status, reason, null, null);
  }
}

class MockWsStreamClient extends WsStreamClient<HostStreamRpcRegistry> {
  sessions: Map<string, MockStreamSession> = new Map();
  subscribeCallCount: number = 0;

  constructor() {
    super({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      // This endpoint resolves no host, so there is none to name.
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: {
        create: () => {
          throw new Error("MockWsStreamClient should not open a websocket");
        },
      },
      dialTimeoutMs: 1_000,
      openAckTimeoutMs: 1_000,
      pingIntervalMs: 25_000,
      pongTimeoutMs: 50_000,
      initialBackoffMs: 10,
      maxBackoffMs: 1_000,
    });
  }

  override subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    this.subscribeCallCount += 1;
    const key = JSON.stringify({ method, params });

    if (!this.sessions.has(key)) {
      this.sessions.set(key, new MockStreamSession());
    }

    const session = this.sessions.get(key);
    if (session === undefined) {
      throw new Error("Session not found");
    }
    return session;
  }

  getSession(method: string, params: unknown): MockStreamSession | undefined {
    const key = JSON.stringify({ method, params });
    return this.sessions.get(key);
  }
}

describe("usePrListSubscription", () => {
  let queryClient: QueryClient;
  let mockWsStreamClient: MockWsStreamClient;

  const createWrapper = () => {
    return ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <StreamRuntimeContext.Provider
          value={{
            wsStreamClient: mockWsStreamClient,
            hostId: null,
            retain: null,
          }}
        >
          {children}
        </StreamRuntimeContext.Provider>
      </QueryClientProvider>
    );
  };

  beforeEach(() => {
    toast.mockReset();
    __resetPrListSubscriptionsForTesting();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    mockWsStreamClient = new MockWsStreamClient();
  });

  afterEach(() => {
    cleanup();
    __resetPrListSubscriptionsForTesting();
    queryClient.clear();
  });

  it("preflights list refresh against the live host row and admits the floor", async () => {
    const liveDirectory = await installHostUpdateGestureDirectory(
      "host1",
      "2.0.0",
      "1.0.0",
    );

    try {
      const { result } = renderHook(
        () =>
          usePrListSubscription({
            hostId: "host1",
            epicId: "epic1",
            mode: "foreground",
            enabled: true,
          }),
        { wrapper: createWrapper() },
      );
      await waitFor(() => {
        expect(mockWsStreamClient.subscribeCallCount).toBe(1);
      });
      const session = mockWsStreamClient.getSession("pr.subscribeListForEpic", {
        epicId: "epic1",
        mode: "foreground",
      });
      if (session === undefined) throw new Error("Expected PR list session");

      await liveDirectory.refreshVersions("1.5.4", "9.9.9");
      act(() => result.current.sendRefresh());

      expect(session.sentClientFrames).toEqual([]);
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
      expect(toast).toHaveBeenCalledTimes(1);
      expect(toast.mock.calls[0]?.[0]).toBe(HOST_UPDATE_SKEW_COPY.title);

      await liveDirectory.refreshVersions("2.0.0", "1.0.0");
      act(() => result.current.sendRefresh());

      expect(toast).toHaveBeenCalledTimes(1);
      expect(session.sentClientFrames).toEqual([
        { kind: "refresh", hasBinaryPayload: false },
      ]);
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    } finally {
      liveDirectory.dispose();
    }
  });

  it("background and foreground subscribers for the same host+epic open two independent sessions, and unmounting one leaves the other open", async () => {
    const { unmount: unmountBackground } = renderHook(
      () =>
        usePrListSubscription({
          hostId: "host1",
          epicId: "epic1",
          mode: "background",
          enabled: true,
        }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    });
    const backgroundSession = mockWsStreamClient.getSession(
      "pr.subscribeListForEpic",
      { epicId: "epic1", mode: "background" },
    );
    expect(backgroundSession).toBeDefined();
    if (backgroundSession === undefined) return;
    expect(backgroundSession.closed).toBe(false);

    // A foreground subscriber for the SAME host+epic mounts too - the module
    // keys shared subscriptions by (client, hostId, epicId, mode), so this
    // must open a SECOND, independent session rather than reusing/collapsing
    // into the background one.
    const { unmount: unmountForeground } = renderHook(
      () =>
        usePrListSubscription({
          hostId: "host1",
          epicId: "epic1",
          mode: "foreground",
          enabled: true,
        }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(2);
    });
    const foregroundSession = mockWsStreamClient.getSession(
      "pr.subscribeListForEpic",
      { epicId: "epic1", mode: "foreground" },
    );
    expect(foregroundSession).toBeDefined();
    if (foregroundSession === undefined) return;

    expect(foregroundSession).not.toBe(backgroundSession);
    expect(backgroundSession.closed).toBe(false);
    expect(foregroundSession.closed).toBe(false);

    // Unmounting the foreground subscriber tears down ONLY its own session -
    // the background session (still ref-counted by its own mounted consumer)
    // must not collapse.
    unmountForeground();
    expect(foregroundSession.closed).toBe(true);
    expect(backgroundSession.closed).toBe(false);

    // Unmounting the last (background) subscriber tears its session down too.
    unmountBackground();
    expect(backgroundSession.closed).toBe(true);
  });

  it("shows a stream that ended because the host has a key this connection was not given as the ordinary stream failure, through the real shared stream adapter, with neither the internal code nor key wording", async () => {
    // The raw fatal is injected UNDER the adapter the app really builds for a
    // remote host, so the copy the hook shows is the adapter's output.
    const adapter = new RemoteStreamClient({
      subscribeWithParamsProvider: (method: string, provider: () => unknown) =>
        mockWsStreamClient.subscribe(method as never, provider() as never),
      isClosed: () => false,
      onClosed: () => () => undefined,
    } as never);
    const adaptedWrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <StreamRuntimeContext.Provider
          value={{ wsStreamClient: adapter, hostId: null, retain: null }}
        >
          {children}
        </StreamRuntimeContext.Provider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () =>
        usePrListSubscription({
          hostId: "host1",
          epicId: "epic1",
          mode: "foreground",
          enabled: true,
        }),
      { wrapper: adaptedWrapper },
    );
    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    });
    const session = mockWsStreamClient.getSession("pr.subscribeListForEpic", {
      epicId: "epic1",
      mode: "foreground",
    });
    if (session === undefined) throw new Error("expected a session");

    act(() => {
      session.emitStatus("closed", {
        kind: "fatalError",
        details: {
          code: HOST_HAS_PQ_KEY_FATAL_CODE,
          reason:
            "The host has a post-quantum key this connection was not given",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
        signInVerdict: null,
      });
    });

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });
    const message = result.current.error?.message ?? "";
    expect(message).toBe(
      "The Pull Requests stream failed (RPC_ERROR): Remote session is closed",
    );
  });

  it("shows a subscription requested after its session's host key was learned as the existing closed-stream failure, through the real cache view and adapter", async () => {
    const sHex = staticKeyHex("pr-hook-retired");
    // A session that does not report itself closed, so the hook still reaches
    // the retired view and meets the late-subscribe reason itself.
    const session = {
      start: () => undefined,
      isClosed: () => false,
      isReady: () => true,
      isSilentFor: () => false,
      sendUnary: () => Promise.resolve({}),
      subscribe: () => {
        throw new Error("a retired view must not reach the session");
      },
      subscribeAtVersion: () => {
        throw new Error("a retired view must not reach the session");
      },
      subscribeWithParamsProvider: () => {
        throw new Error("a retired view must not reach the session");
      },
      subscribeWithParamsProviderAtVersion: () => {
        throw new Error("a retired view must not reach the session");
      },
      notifyBearerRotated: () => undefined,
      notifyCloudVerdictChanged: () => undefined,
      wake: () => undefined,
      forceReconnect: () => undefined,
      redialIfWaiting: () => undefined,
      onClosed: () => () => undefined,
      subscribeAvailabilityRecovered: () => () => undefined,
      subscribeReadinessLost: () => () => undefined,
      getMethodSupport: () => "unknown",
      getMethodSchemaVersion: () => null,
      subscribeMethodSupport: () => () => undefined,
      noiseSuite: () => 1,
      terminalFatal: () => null,
      close: () => undefined,
    };
    const view = acquireRemoteSession(
      {
        hostId: "host1",
        userId: "user-1",
        hostPublicKey: sHex,
        hostPqPublicKey: null,
        relayAttachUrl: "wss://relay.test/attach",
        authRecovery: "revalidate",
        authEpoch: "lease-1",
        openAuth: "session-grant-or-sign-in",
      },
      { proactiveWakeEligible: true },
      () => session as never,
    );
    acceptHostPqKeyForDial("host1", sHex, pqKeyWire("pr-hook-retired"));
    const adapter = new RemoteStreamClient(view);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <StreamRuntimeContext.Provider
          value={{ wsStreamClient: adapter, hostId: null, retain: null }}
        >
          {children}
        </StreamRuntimeContext.Provider>
      </QueryClientProvider>
    );

    const { result } = renderHook(
      () =>
        usePrListSubscription({
          hostId: "host1",
          epicId: "epic1",
          mode: "foreground",
          enabled: true,
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.error).not.toBeNull();
    });
    const message = result.current.error?.message ?? "";
    expect(message.toLowerCase()).not.toContain("superseded");
    expect(message.toLowerCase()).not.toContain("post-quantum");
    expect(message).toContain("CLIENT_CLOSED");
    clearHostKeyPinStore();
    retireAllRemoteSessions();
  });

  it("flipping enabled from true to false tears down the underlying session (renderer-side proof that a whole-sidebar collapse unsubscribes)", async () => {
    const { rerender } = renderHook(
      (props: { enabled: boolean }) =>
        usePrListSubscription({
          hostId: "host1",
          epicId: "epic1",
          mode: "foreground",
          enabled: props.enabled,
        }),
      { wrapper: createWrapper(), initialProps: { enabled: true } },
    );

    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    });
    const session = mockWsStreamClient.getSession("pr.subscribeListForEpic", {
      epicId: "epic1",
      mode: "foreground",
    });
    expect(session).toBeDefined();
    if (session === undefined) return;
    expect(session.closed).toBe(false);

    // The body stays mounted through a CSS-only sidebar collapse - only
    // `enabled` flips. The hook's own effect cleanup (ref count -> 0) must be
    // what tears the transport down, since mount-gating alone doesn't apply.
    rerender({ enabled: false });

    await waitFor(() => {
      expect(session.closed).toBe(true);
    });
  });
});
