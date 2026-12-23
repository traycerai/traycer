import { useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { StubStreamWebSocket } from "@traycer-clients/shared/host-transport/__testing__/stub-stream-socket";
import { createReleasedHostMemory } from "@traycer-clients/shared/host-transport/released-sign-on";
import { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  recordStreamClientViewer,
  StreamRuntimeContext,
} from "@/lib/host/stream-runtime-context";
import { ChatRecordsStreamMount } from "@/providers/chat-records-stream-mount";
import { acquireSharedGlobalResourceStream } from "../shared-global-resource-stream";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("settles resource and capability-gated chat subscriptions after owner sign-in", async () => {
  vi.useFakeTimers();
  const sockets: StubStreamWebSocket[] = [];
  const signedIn = new MutableBearerLease("sign-in", "user-a");
  const hosts = createReleasedHostMemory();
  hosts.observeInstance(mockLocalHostEntry.hostId, "instance-a");
  const client = new WsStreamClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    endpoint: () => mockLocalHostEntry,
    hostId: mockLocalHostEntry.hostId,
    bearer: () => null,
    userId: "user-a",
    releasedSignOn: {
      signIn: () => signedIn,
      recovery: null,
      hostTokenUnobtainable: () => true,
      ownerSignInEligible: () => true,
      heldTokenRefused: () => false,
      forgetHeldRefusal: () => undefined,
      mayPresentSignIn: () => true,
      hosts,
    },
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: {
      create: () => {
        const socket = new StubStreamWebSocket();
        sockets.push(socket);
        return socket;
      },
    },
    dialTimeoutMs: 1000,
    openAckTimeoutMs: 1000,
    pingIntervalMs: 25000,
    pongTimeoutMs: 50000,
    initialBackoffMs: 10,
    maxBackoffMs: 1000,
  });
  // Recorded where the app builds its stream client: the chat records mount
  // subscribes only for a client whose viewer and generation are known.
  recordStreamClientViewer(client, "user-a");
  const resourceStatus = vi.fn();
  function Resource(): null {
    useEffect(() => {
      const lease = acquireSharedGlobalResourceStream(
        client,
        mockLocalHostEntry.hostId,
        {
          onSnapshot: vi.fn(),
          onUpdate: vi.fn(),
          onConnectionStatus: resourceStatus,
          onScopeSupport: vi.fn(),
        },
      );
      return () => lease.close();
    }, []);
    return null;
  }
  const queryClient = new QueryClient();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <StreamRuntimeContext.Provider
        value={{
          wsStreamClient: client,
          hostId: mockLocalHostEntry.hostId,
          retain: null,
        }}
      >
        <Resource />
        <ChatRecordsStreamMount />
      </StreamRuntimeContext.Provider>
    </QueryClientProvider>,
  );
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sockets).toHaveLength(2);
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        sockets[i].fireOpen();
        await vi.advanceTimersByTimeAsync(0);
        expect(sockets[i].textSent.length).toBeGreaterThan(0);
        const open = JSON.parse(sockets[i].textSent[0]) as Record<
          string,
          unknown
        >;
        expect(open.token).toBe(NO_HOST_TOKEN_PROBE);
        sockets[i].fireText({
          kind: "fatalError",
          details: {
            code: "UNAUTHORIZED",
            reason: "refused",
            doorReason: "owner_sign_in",
            retryable: false,
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        });
      });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sockets).toHaveLength(4);
    await act(async () => {
      sockets[2].fireOpen();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets[2].textSent.length).toBeGreaterThan(0);
      const open = JSON.parse(sockets[2].textSent[0]) as Record<
        string,
        unknown
      >;
      expect(open.token).toBe("sign-in");
      sockets[2].fireText({ kind: "openAck", manifest: open.manifest });
    });
    expect(resourceStatus).toHaveBeenCalledWith("open", null);
    expect(client.getMethodSupport("host.chatRecords.subscribe")).toBe(
      "supported",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sockets).toHaveLength(5);
    await act(async () => {
      sockets[4].fireOpen();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets[4].textSent.length).toBeGreaterThan(0);
      const open = JSON.parse(sockets[4].textSent[0]) as Record<
        string,
        unknown
      >;
      expect(open.token).toBe(NO_HOST_TOKEN_PROBE);
      sockets[4].fireText({
        kind: "fatalError",
        details: {
          code: "UNAUTHORIZED",
          reason: "refused",
          doorReason: "owner_sign_in",
          retryable: false,
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sockets).toHaveLength(6);
    await act(async () => {
      sockets[5].fireOpen();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets[5].textSent.length).toBeGreaterThan(0);
      const open = JSON.parse(sockets[5].textSent[0]) as Record<
        string,
        unknown
      >;
      expect(open.token).toBe("sign-in");
      sockets[5].fireText({ kind: "openAck", manifest: open.manifest });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3001);
    });
    expect(sockets).toHaveLength(6);
  } finally {
    view.unmount();
    queryClient.clear();
    client.close("test finished");
  }
});
