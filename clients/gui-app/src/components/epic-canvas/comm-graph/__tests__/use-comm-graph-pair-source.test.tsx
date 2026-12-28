/**
 * Where a pair's panel gets the messages from before the graph's own: the real
 * hook, over a real `HostClient` of the one computer the feed comes through.
 */
const bindingMock = vi.hoisted(
  (): { current: { readonly hostClient: unknown } | null } => ({
    current: null,
  }),
);
const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => bindingMock.current,
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));
vi.mock("@/hooks/host/use-listed-hosts", () => ({
  useListedHosts: () => LISTED,
}));

import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  pairCursor,
  pairEvent,
  pairPosition,
} from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import { setPagedGraphOpenerForTests } from "@/lib/comm-graph/__tests__/cloud-page-ports";
import { personComputer } from "@/lib/comm-graph/__tests__/listed-computers";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

const METHOD = "host.communicationGraph.readPairPage";
const RELAY = "computer-1";
const LISTED = [personComputer(RELAY)];
const HEAD = {
  ingestVersion: 10,
  eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
};

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

describe("a pair panel's source of earlier messages", () => {
  const requests: Array<RequestOfMethod<HostRpcRegistry, typeof METHOD>> = [];

  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    signIn("user-a");
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    setPagedGraphOpenerForTests(({ handlers }) => {
      handlers.onStatus("live");
      handlers.onAvailability("available");
      handlers.onSnapshot([], HEAD.ingestVersion, null);
      handlers.onCaughtUp(null, HEAD.ingestVersion);
      return { close: () => undefined };
    });
    requests.length = 0;
    const hostClient = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(new QueryClient()),
      findHostById: (hostId) => (hostId === RELAY ? LISTED[0] : null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `pair-page-${requests.length}`,
        handlers: {
          [METHOD]: (request) => {
            requests.push(request);
            return {
              result: "page",
              events: [
                pairEvent({
                  id: 4,
                  from: "agent-a",
                  to: "agent-b",
                  messageText: "an earlier message",
                  originRefId: "receipt-4",
                }),
              ],
              next: pairPosition(4),
              resumeCursor: HEAD,
            };
          },
        },
      }),
    });
    hostClient.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    bindingMock.current = { hostClient };
  });

  afterEach(() => {
    cleanup();
    bindingMock.current = null;
    useAuthStore.getState().setSignedOut();
    setPagedGraphOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  it("asks the computer the feed comes through, and no longer once another person is signed in", async () => {
    const { result } = renderHook(() =>
      useCommGraphHeldFeed("epic-1", [RELAY], null),
    );
    await waitFor(() =>
      expect(result.current.pairSource?.read ?? null).not.toBeNull(),
    );
    const read = result.current.pairSource?.read;
    if (read === null || read === undefined) throw new Error("no reader");
    const readOlder = () =>
      read(
        { a: "agent-a", b: "agent-b", farTask: null, isFarIdKnownHere: true },
        { feed: null, before: pairPosition(5) },
        new AbortController().signal,
      );

    const page = await readOlder();

    expect(requests).toEqual([
      expect.objectContaining({ epicId: "epic-1", before: pairPosition(5) }),
    ]);
    expect(page).toEqual({
      rows: [
        expect.objectContaining({
          eventId: pairCursor(4).eventId,
          timestamp: 4_000,
          messageText: "an earlier message",
        }),
      ],
      next: pairPosition(4),
    });

    act(() => signIn("user-b"));

    await expect(readOlder()).rejects.toThrow("The graph feed changed");
    expect(requests).toHaveLength(1);
  });
});
