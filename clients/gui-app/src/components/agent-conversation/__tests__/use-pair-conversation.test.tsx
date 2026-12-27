import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type {
  CommGraphCloudSubscriptionOpener,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { AgentConversationSides } from "@/components/agent-conversation/agent-conversation-rows";
import { usePairConversation } from "@/components/agent-conversation/use-pair-conversation";

const METHOD = "host.communicationGraph.readPairPage";
const EPIC_ID = "pair-conversation-test";
const SIDES: AgentConversationSides = {
  a: new Set(["bot-a"]),
  b: new Set(["bot-b", "thread-b"]),
};
const INITIAL_CURSOR = cursor(9, 9);

type PairRequest = RequestOfMethod<HostRpcRegistry, typeof METHOD>;
type PairResponse = ResponseOfMethod<HostRpcRegistry, typeof METHOD>;
type PairPage = Extract<PairResponse, { readonly result: "page" }>;
type PairEvent = PairPage["events"][number];

function cursor(
  ingestVersion: number,
  id: number,
): HostCommunicationGraphCloudFeedCursor {
  return {
    ingestVersion,
    eventId: `018f2e34-1234-7abc-8def-${id.toString(16).padStart(12, "0")}`,
  };
}

function event(
  id: number,
  senderAgentId: string,
  receiverAgentId: string,
): PairEvent {
  const ingestVersion = id;
  return {
    eventId: cursor(ingestVersion, id).eventId,
    originHostId: "host-a",
    originSequence: id,
    ingestVersion,
    kind: "a2a_message",
    capturedAt: id * 1000,
    senderAgentId,
    receiverAgentId,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: `message ${String(id)}`,
    noticeReason: null,
    originKind: "gui_message",
    originChatId: receiverAgentId,
    originRefId: `receipt-${String(id)}`,
    peerEpicId: null,
    historicalUpload: false,
  };
}

type PairPosition = NonNullable<PairPage["next"]>;

function position(id: number): PairPosition {
  return { capturedAt: id * 1000, eventId: cursor(id, id).eventId };
}

function page(
  events: PairPage["events"],
  next: PairPosition | null,
  resumeCursor: HostCommunicationGraphCloudFeedCursor | null,
): PairPage {
  return { result: "page", events, next, resumeCursor };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolvePromise: (value: T) => void = () => {
    throw new Error("deferred promise is not initialized");
  };
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function createClient(
  respond: (request: PairRequest) => PairResponse | Promise<PairResponse>,
): {
  readonly client: HostClient<HostRpcRegistry>;
  readonly spine: HostClient<HostRpcRegistry>;
  readonly requests: PairRequest[];
} {
  const requests: PairRequest[] = [];
  let requestId = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `pair-read-${String((requestId += 1))}`,
    handlers: {
      [METHOD]: (request) => {
        requests.push(request);
        return respond(request);
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "pair-test",
    }),
  );
  return {
    client: spine.createRequester(mockLocalHostEntry),
    spine,
    requests,
  };
}

function createOpener(): {
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly calls: CommGraphCloudSubscriptionRequest[];
  readonly close: () => void;
} {
  const calls: CommGraphCloudSubscriptionRequest[] = [];
  const close = vi.fn();
  return {
    calls,
    close,
    opener: (request) => {
      calls.push(request);
      return { close };
    },
  };
}

function usePair(
  client: HostClient<HostRpcRegistry> | null,
  opener: CommGraphCloudSubscriptionOpener,
  visible: boolean,
  sides: AgentConversationSides,
) {
  return usePairConversation({
    epicId: EPIC_ID,
    sides,
    relayHostId: "host-a",
    client,
    opener,
    visible,
  });
}

describe("usePairConversation", () => {
  it("shows the first page and becomes ready", async () => {
    const newest = event(9, "bot-a", "bot-b");
    const fake = createClient(() => page([newest], null, INITIAL_CURSOR));
    const { result } = renderHook(() =>
      usePair(fake.client, () => ({ close: vi.fn() }), true, SIDES),
    );

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.events).toEqual([normalizeCloudEvent(newest)]);
    expect(fake.requests).toHaveLength(1);
  });

  it("appends the older page to the start without moving the live cursor", async () => {
    const newest = event(9, "bot-a", "bot-b");
    const older = event(4, "thread-b", "bot-a");
    const olderPage = deferred<PairResponse>();
    const fake = createClient((request) =>
      request.before === null
        ? page([newest], position(4), INITIAL_CURSOR)
        : olderPage.promise,
    );
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await waitFor(() => expect(tail.calls).toHaveLength(1));
    const liveCursor = tail.calls[0]?.readSinceCursor();

    act(() => result.current.loadOlder());
    await waitFor(() => expect(result.current.loadingOlder).toBe(true));
    await act(async () => {
      // A later page has a resume cursor of its own, past the first one's.
      olderPage.resolve(page([older], null, cursor(20, 20)));
      await olderPage.promise;
    });
    await waitFor(() => expect(result.current.reachedStart).toBe(true));
    expect(result.current.events).toEqual([
      normalizeCloudEvent(older),
      normalizeCloudEvent(newest),
    ]);
    expect(tail.calls[0]?.readSinceCursor()).toEqual(liveCursor);
  });

  it("opens the feed at the first page's resume cursor after an older page", async () => {
    const fake = createClient((request) =>
      request.before === null
        ? page([event(9, "bot-a", "bot-b")], position(4), INITIAL_CURSOR)
        : page([event(4, "bot-b", "bot-a")], null, cursor(20, 20)),
    );
    const tail = createOpener();
    const { result, rerender } = renderHook(
      ({ visible }: { readonly visible: boolean }) =>
        usePair(fake.client, tail.opener, visible, SIDES),
      { initialProps: { visible: false } },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => result.current.loadOlder());
    await waitFor(() => expect(result.current.reachedStart).toBe(true));

    rerender({ visible: true });
    await waitFor(() => expect(tail.calls).toHaveLength(1));
    expect(tail.calls[0]?.readSinceCursor()).toEqual(INITIAL_CURSOR);
  });

  it("orders a same-time tie across two pages by event id", async () => {
    const higher = {
      ...event(2, "bot-a", "bot-b"),
      originHostId: "host-a",
      originSequence: 1,
      capturedAt: 5_000,
    };
    const lower = {
      ...event(1, "bot-b", "bot-a"),
      originHostId: "host-z",
      originSequence: 2,
      capturedAt: 5_000,
    };
    const fake = createClient((request) =>
      request.before === null
        ? page(
            [higher],
            { capturedAt: higher.capturedAt, eventId: higher.eventId },
            INITIAL_CURSOR,
          )
        : page([lower], null, null),
    );
    const { result } = renderHook(() =>
      usePair(fake.client, () => ({ close: vi.fn() }), true, SIDES),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => result.current.loadOlder());
    await waitFor(() => expect(result.current.reachedStart).toBe(true));
    expect(result.current.events).toEqual([
      normalizeCloudEvent(lower),
      normalizeCloudEvent(higher),
    ]);
  });

  it("asks from next after an empty page that has one", async () => {
    const survivor = event(4, "bot-b", "bot-a");
    const fake = createClient((request) =>
      request.before === null
        ? page([], position(7), INITIAL_CURSOR)
        : page([survivor], null, null),
    );
    const { result } = renderHook(() =>
      usePair(fake.client, () => ({ close: vi.fn() }), true, SIDES),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.reachedStart).toBe(false);

    act(() => result.current.loadOlder());
    await waitFor(() => expect(result.current.reachedStart).toBe(true));
    expect(fake.requests.map((request) => request.before)).toStrictEqual([
      null,
      position(7),
    ]);
    expect(result.current.events).toEqual([normalizeCloudEvent(survivor)]);
  });

  it("opens the tail only while visible and resumes after applied rows and caught-up cursors", async () => {
    const initial = event(9, "bot-a", "bot-b");
    const live = event(11, "bot-b", "bot-a");
    const caughtUp = cursor(12, 12);
    const fake = createClient(() => page([initial], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result, rerender } = renderHook(
      ({ visible }: { readonly visible: boolean }) =>
        usePair(fake.client, tail.opener, visible, SIDES),
      { initialProps: { visible: false } },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(tail.calls).toHaveLength(0);

    rerender({ visible: true });
    await waitFor(() => expect(tail.calls).toHaveLength(1));
    expect(tail.calls[0]?.readSinceCursor()).toEqual(INITIAL_CURSOR);
    act(() => tail.calls[0]?.handlers.onEvent(live));
    await waitFor(() =>
      expect(result.current.events).toContainEqual(normalizeCloudEvent(live)),
    );

    rerender({ visible: false });
    await waitFor(() => expect(tail.close).toHaveBeenCalledTimes(1));
    rerender({ visible: true });
    await waitFor(() => expect(tail.calls).toHaveLength(2));
    expect(tail.calls[1]?.readSinceCursor()).toEqual(
      cursor(live.ingestVersion, 11),
    );
    act(() => tail.calls[1]?.handlers.onCaughtUp(caughtUp, 10));
    rerender({ visible: false });
    await waitFor(() => expect(tail.close).toHaveBeenCalledTimes(2));
    rerender({ visible: true });
    await waitFor(() => expect(tail.calls).toHaveLength(3));
    expect(tail.calls[2]?.readSinceCursor()).toEqual(caughtUp);
  });

  it("deduplicates an event delivered by both the page and the feed", async () => {
    const shared = event(8, "bot-a", "bot-b");
    const fake = createClient(() => page([shared], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );
    await waitFor(() => expect(tail.calls).toHaveLength(1));

    act(() => tail.calls[0]?.handlers.onEvent(shared));
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    expect(result.current.events).toEqual([normalizeCloudEvent(shared)]);
  });

  it("drops feed rows that do not cross the sides", async () => {
    const matching = event(1, "thread-b", "bot-a");
    const sameSide = event(2, "bot-a", "bot-a");
    const otherChats = event(3, "other", "bot-a");
    const fake = createClient(() => page([], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );
    await waitFor(() => expect(tail.calls).toHaveLength(1));

    act(() =>
      tail.calls[0]?.handlers.onSnapshot(
        [matching, sameSide, otherChats],
        3,
        null,
      ),
    );
    await waitFor(() =>
      expect(result.current.events).toEqual([normalizeCloudEvent(matching)]),
    );
  });

  it("falls back when cloud history reports unavailable", async () => {
    const fake = createClient(() => ({
      result: "unavailable",
      reason: "server-unsupported",
    }));
    const { result } = renderHook(() =>
      usePair(fake.client, () => ({ close: vi.fn() }), true, SIDES),
    );

    await waitFor(() => expect(result.current.status).toBe("fallback"));
  });

  it("falls back on an older peer's answer with before and no next", async () => {
    // What a peer of the earlier shape sends: the response type does not allow it.
    const older = page([event(9, "bot-a", "bot-b")], null, INITIAL_CURSOR);
    Reflect.deleteProperty(older, "next");
    Object.assign(older, { before: null });
    const fake = createClient(() => older);
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );

    await waitFor(() => expect(result.current.status).toBe("fallback"));
    expect(result.current.events).toEqual([]);
    expect(tail.calls).toHaveLength(0);
  });

  it("falls back when the page request rejects", async () => {
    const fake = createClient(() => Promise.reject(new Error("read failed")));
    const { result } = renderHook(() =>
      usePair(fake.client, () => ({ close: vi.fn() }), true, SIDES),
    );

    await waitFor(() => expect(result.current.status).toBe("fallback"));
  });

  it("falls back without sending a read when either side exceeds 32 chats", async () => {
    const tooManySides: AgentConversationSides = {
      a: new Set(
        Array.from({ length: 33 }, (_, index) => `bot-${String(index)}`),
      ),
      b: new Set(["bot-b"]),
    };
    const fake = createClient(() => page([], null, null));
    const { result } = renderHook(() =>
      usePair(fake.client, () => ({ close: vi.fn() }), true, tooManySides),
    );

    await waitFor(() => expect(result.current.status).toBe("fallback"));
    expect(fake.requests).toHaveLength(0);
  });

  it("falls back when the live feed reports unsupported", async () => {
    const fake = createClient(() => page([], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );
    await waitFor(() => expect(tail.calls).toHaveLength(1));

    act(() => tail.calls[0]?.handlers.onStatus("unsupported"));
    await waitFor(() => expect(result.current.status).toBe("fallback"));
  });

  it("falls back when an opened live feed becomes unreachable", async () => {
    const fake = createClient(() => page([], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await waitFor(() => expect(tail.calls).toHaveLength(1));

    act(() => tail.calls[0]?.handlers.onStatus("unreachable"));

    await waitFor(() => expect(result.current.status).toBe("fallback"));
  });

  it("falls back when an opened live feed fails", async () => {
    const fake = createClient(() => page([], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await waitFor(() => expect(tail.calls).toHaveLength(1));

    act(() => tail.calls[0]?.handlers.onStatus("failed"));

    await waitFor(() => expect(result.current.status).toBe("fallback"));
  });

  it("stays ready through reconnecting and resumes from the live cursor", async () => {
    const initial = event(9, "bot-a", "bot-b");
    const live = event(11, "bot-b", "bot-a");
    const fake = createClient(() => page([initial], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );
    await waitFor(() => expect(tail.calls).toHaveLength(1));

    act(() => tail.calls[0]?.handlers.onEvent(live));
    act(() => tail.calls[0]?.handlers.onStatus("reconnecting"));

    expect(result.current.status).toBe("ready");
    expect(tail.calls[0]?.readSinceCursor()).toEqual(cursor(11, 11));
    act(() => tail.calls[0]?.handlers.onStatus("live"));
    expect(result.current.status).toBe("ready");
  });

  it("falls back when opening the live feed throws after history succeeds", async () => {
    const fake = createClient(() => page([], null, INITIAL_CURSOR));
    const opener = vi.fn<CommGraphCloudSubscriptionOpener>(() => {
      throw new Error("relay unavailable");
    });
    const { result } = renderHook(() =>
      usePair(fake.client, opener, true, SIDES),
    );

    await waitFor(() => expect(result.current.status).toBe("fallback"));
    expect(fake.requests).toHaveLength(1);
  });

  it("falls back when the live snapshot carries a deletion frontier", async () => {
    const fake = createClient(() => page([], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );
    await waitFor(() => expect(tail.calls).toHaveLength(1));

    act(() =>
      tail.calls[0]?.handlers.onSnapshot([event(8, "bot-a", "bot-b")], 12, 7),
    );

    await waitFor(() => expect(result.current.status).toBe("fallback"));
  });

  it("retries an older read after the relay returns", async () => {
    const fake = createClient((request) =>
      request.before === null
        ? page([event(9, "bot-a", "bot-b")], position(4), INITIAL_CURSOR)
        : page([event(4, "bot-b", "bot-a")], null, null),
    );
    const initialProps: {
      readonly client: HostClient<HostRpcRegistry> | null;
    } = { client: fake.client };
    const { result, rerender } = renderHook(
      ({ client }) => usePair(client, () => ({ close: vi.fn() }), true, SIDES),
      { initialProps },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ client: null });

    act(() => result.current.loadOlder());
    expect(fake.requests).toHaveLength(1);
    expect(result.current.loadingOlder).toBe(false);

    rerender({ client: fake.client });
    act(() => result.current.loadOlder());
    await waitFor(() => expect(fake.requests).toHaveLength(2));
    await waitFor(() => expect(result.current.reachedStart).toBe(true));
  });

  it("retains existing event objects across matching and unrelated feed appends", async () => {
    const initial = event(9, "bot-a", "bot-b");
    const matching = event(10, "bot-b", "bot-a");
    const unrelated = event(12, "other", "bot-a");
    const fake = createClient(() => page([initial], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );
    await waitFor(() => expect(tail.calls).toHaveLength(1));
    const original = result.current.events[0];

    act(() => tail.calls[0]?.handlers.onEvent(matching));
    const afterMatching = result.current.events.find(
      (row) => row.eventId === initial.eventId,
    );
    expect(afterMatching).toBe(original);

    act(() => tail.calls[0]?.handlers.onSnapshot([unrelated], 12, null));
    const afterUnrelated = result.current.events.find(
      (row) => row.eventId === initial.eventId,
    );
    expect(afterUnrelated).toBe(original);
  });

  it("coalesces synchronous loadOlder calls into one older request", async () => {
    const pending = deferred<PairResponse>();
    const fake = createClient((request) =>
      request.before === null
        ? page([event(9, "bot-a", "bot-b")], position(4), INITIAL_CURSOR)
        : pending.promise,
    );
    const { result } = renderHook(() =>
      usePair(fake.client, () => ({ close: vi.fn() }), true, SIDES),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => {
      result.current.loadOlder();
      result.current.loadOlder();
    });
    await waitFor(() => expect(fake.requests).toHaveLength(2));
    expect(result.current.loadingOlder).toBe(true);
    await act(async () => {
      pending.resolve(page([], null, null));
      await pending.promise;
    });
    await waitFor(() => expect(result.current.loadingOlder).toBe(false));
    expect(fake.requests).toHaveLength(2);
  });

  it("ignores an in-flight first page after unmount aborts it", async () => {
    const pending = deferred<PairResponse>();
    const fake = createClient(() => pending.promise);
    const requestForWithOptions = vi.spyOn(fake.spine, "requestForWithOptions");
    const { result, unmount } = renderHook(() =>
      usePair(fake.client, () => ({ close: vi.fn() }), true, SIDES),
    );
    await waitFor(() => expect(fake.requests).toHaveLength(1));
    unmount();
    expect(requestForWithOptions.mock.calls[0]?.[3].signal?.aborted).toBe(true);

    await act(async () => {
      pending.resolve(page([event(9, "bot-a", "bot-b")], null, INITIAL_CURSOR));
      await pending.promise;
    });
    expect(result.current.status).toBe("loading");
    expect(result.current.events).toEqual([]);
  });
});
