/**
 * Where a pair panel gets the messages from before the graph's part: the real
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
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  deferred,
  pairCursor,
  pairEvent,
  pairPosition,
} from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import type {
  CommGraphPairPageReader,
  CommGraphPairSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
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
const SIDES = { a: ["agent-a"], b: ["agent-b"] };

type PairRequest = RequestOfMethod<HostRpcRegistry, typeof METHOD>;
type PairAnswer = ResponseOfMethod<HostRpcRegistry, typeof METHOD>;

const EARLIER = pairEvent({
  id: 4,
  from: "agent-a",
  to: "agent-b",
  messageText: "an earlier message",
  originRefId: "receipt-4",
});
const PAGE: PairAnswer = {
  result: "page",
  events: [EARLIER],
  next: pairPosition(4),
  resumeCursor: null,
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

/** What the relay was asked, each request answered by `respond`. */
function connectRelay(
  respond: () => PairAnswer | Promise<PairAnswer>,
): PairRequest[] {
  const requests: PairRequest[] = [];
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (hostId) => (hostId === RELAY ? LISTED[0] : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `pair-page-${String(requests.length)}`,
      handlers: {
        [METHOD]: (request) => {
          requests.push(request);
          return respond();
        },
      },
    }),
  });
  hostClient.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  bindingMock.current = { hostClient };
  return requests;
}

/** The open graph's source for a panel, once the relay can be asked. */
async function openGraph() {
  const { result } = renderHook(() =>
    useCommGraphHeldFeed("epic-1", [RELAY], null),
  );
  const source = (): CommGraphPairSource => {
    const { pairSource } = result.current;
    if (pairSource === null) throw new Error("expected a source");
    return pairSource;
  };
  await waitFor(() => expect(source().read).not.toBeNull());
  return source;
}

function readerOf(source: CommGraphPairSource): CommGraphPairPageReader {
  if (source.read === null) throw new Error("expected a reader");
  return source.read;
}

describe("a pair panel's source of earlier messages", () => {
  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    signIn("user-a");
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    setPagedGraphOpenerForTests(({ handlers }) => {
      handlers.onStatus("live");
      handlers.onAvailability("available");
      handlers.onSnapshot([], 0, null);
      handlers.onCaughtUp(null, 0);
      return { close: () => undefined };
    });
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

  it("asks the computer the feed comes through, and brings the rows as the graph holds them", async () => {
    const requests = connectRelay(() => PAGE);
    const source = await openGraph();

    const page = await readerOf(source())(
      SIDES,
      pairPosition(5),
      new AbortController().signal,
    );

    expect(requests).toEqual([
      expect.objectContaining({
        epicId: "epic-1",
        sides: SIDES,
        before: pairPosition(5),
      }),
    ]);
    expect(page.next).toEqual(pairPosition(4));
    expect(page.rows).toEqual([
      expect.objectContaining({
        eventId: pairCursor(4).eventId,
        timestamp: 4_000,
        messageText: "an earlier message",
      }),
    ]);
  });

  it("brings one person nothing once another is signed in, nor what was on its way", async () => {
    const onItsWay = deferred<PairAnswer>();
    const requests = connectRelay(() => onItsWay.promise);
    const source = await openGraph();
    const before = source();
    const read = () =>
      readerOf(before)(SIDES, pairPosition(5), new AbortController().signal);
    const early = read();
    await waitFor(() => expect(requests).toHaveLength(1));

    act(() => signIn("user-b"));
    onItsWay.resolve(PAGE);

    await expect(early).rejects.toThrow("The graph feed changed");
    await expect(read()).rejects.toThrow("The graph feed changed");
    expect(requests).toHaveLength(1);
    expect(source().scope).not.toBe(before.scope);
  });
});
