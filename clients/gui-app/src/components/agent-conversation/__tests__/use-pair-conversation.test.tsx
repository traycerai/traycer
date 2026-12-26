import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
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
import { deferred, pairCursor, pairEvent } from "./pair-read-fixtures";

const METHOD = "host.communicationGraph.readPairPage";
const EPIC_ID = "pair-conversation-test";
const SIDES: AgentConversationSides = {
  a: new Set(["bot-a"]),
  b: new Set(["bot-b", "thread-b"]),
};
const INITIAL_CURSOR = pairCursor(9);

type PairRequest = RequestOfMethod<HostRpcRegistry, typeof METHOD>;
type PairResponse = ResponseOfMethod<HostRpcRegistry, typeof METHOD>;
type PairPage = Extract<PairResponse, { readonly result: "page" }>;
type PairEvent = PairPage["events"][number];

function event(
  id: number,
  senderAgentId: string,
  receiverAgentId: string,
): PairEvent {
  return pairEvent({
    id,
    from: senderAgentId,
    to: receiverAgentId,
    messageText: `message ${String(id)}`,
    originRefId: `receipt-${String(id)}`,
  });
}

function page(
  events: PairPage["events"],
  before: HostCommunicationGraphCloudFeedCursor | null,
  resumeCursor: HostCommunicationGraphCloudFeedCursor | null,
): PairPage {
  return { result: "page", events, before, resumeCursor };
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

function ignoreReject(): void {}

interface Relayed {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly relayHostId: string;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly visible: boolean;
  readonly sides: AgentConversationSides;
  readonly rejectRelay: () => void;
}

function usePairThrough(relayed: Relayed) {
  return usePairConversation({ epicId: EPIC_ID, ...relayed });
}

function usePair(
  client: HostClient<HostRpcRegistry> | null,
  opener: CommGraphCloudSubscriptionOpener,
  visible: boolean,
  sides: AgentConversationSides,
) {
  return usePairThrough({
    client,
    opener,
    visible,
    sides,
    relayHostId: "host-a",
    rejectRelay: ignoreReject,
  });
}

/** A pair read through `relayed`, which a rerender moves to another host. */
function renderRelayed(relayed: Relayed) {
  return renderHook((props: Relayed) => usePairThrough(props), {
    initialProps: relayed,
  });
}

function relayed(
  client: HostClient<HostRpcRegistry>,
  opener: CommGraphCloudSubscriptionOpener,
  rejectRelay: () => void,
): Relayed {
  return {
    client,
    opener,
    rejectRelay,
    relayHostId: "host-a",
    visible: true,
    sides: SIDES,
  };
}

function noFeed(): { readonly close: () => void } {
  return { close: () => undefined };
}

const UNAVAILABLE: PairResponse = {
  result: "unavailable",
  reason: "too-many-pairs",
};

function chats(prefix: string, count: number): ReadonlySet<string> {
  return new Set(
    Array.from({ length: count }, (_, index) => `${prefix}-${String(index)}`),
  );
}

/** Every chat-to-chat combination the two sides name, sorted. */
function combinations(a: Iterable<string>, b: Iterable<string>): string[] {
  const other = [...b];
  return [...a]
    .flatMap((from) => other.map((to) => `${from}|${to}`))
    .sort((left, right) => left.localeCompare(right));
}

/** One chat more than a read takes on a side, so two reads. */
const WIDE_SIDES: AgentConversationSides = {
  a: chats("bot", 33),
  b: new Set(["bot-b"]),
};
/** Whether a read is the one that does not take the last chat of the wide side. */
function isFirstRead(request: PairRequest): boolean {
  return !request.sides.a.includes("bot-32");
}

function rowIds(events: ReadonlyArray<{ readonly id: number }>): number[] {
  return events.map((row) => row.id);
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
        ? page([newest], pairCursor(4), INITIAL_CURSOR)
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
      olderPage.resolve(page([older], null, null));
      await olderPage.promise;
    });
    await waitFor(() => expect(result.current.reachedStart).toBe(true));
    expect(result.current.events).toEqual([
      normalizeCloudEvent(older),
      normalizeCloudEvent(newest),
    ]);
    expect(tail.calls[0]?.readSinceCursor()).toEqual(liveCursor);
  });

  it("opens the tail only while visible and resumes after applied rows and caught-up cursors", async () => {
    const initial = event(9, "bot-a", "bot-b");
    const live = event(11, "bot-b", "bot-a");
    const caughtUp = pairCursor(12);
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
    expect(tail.calls[1]?.readSinceCursor()).toEqual(pairCursor(11));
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

  it("stays ready through reconnecting and resumes from the live cursor", async () => {
    const initial = event(9, "bot-a", "bot-b");
    const live = event(11, "bot-b", "bot-a");
    const fake = createClient(() => page([initial], null, INITIAL_CURSOR));
    const tail = createOpener();
    const rejectRelay = vi.fn();
    const { result } = renderRelayed(
      relayed(fake.client, tail.opener, rejectRelay),
    );
    await waitFor(() => expect(tail.calls).toHaveLength(1));

    act(() => tail.calls[0]?.handlers.onEvent(live));
    act(() => tail.calls[0]?.handlers.onStatus("reconnecting"));
    expect(rejectRelay).not.toHaveBeenCalled();

    expect(result.current.status).toBe("ready");
    expect(tail.calls[0]?.readSinceCursor()).toEqual(pairCursor(11));
    act(() => tail.calls[0]?.handlers.onStatus("live"));
    expect(result.current.status).toBe("ready");
  });

  it("retries an older read after the relay returns", async () => {
    const fake = createClient((request) =>
      request.before === null
        ? page([event(9, "bot-a", "bot-b")], pairCursor(4), INITIAL_CURSOR)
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
        ? page([event(9, "bot-a", "bot-b")], pairCursor(4), INITIAL_CURSOR)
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
    const requestForWithSignal = vi.spyOn(fake.spine, "requestForWithSignal");
    const { result, unmount } = renderHook(() =>
      usePair(fake.client, () => ({ close: vi.fn() }), true, SIDES),
    );
    await waitFor(() => expect(fake.requests).toHaveLength(1));
    unmount();
    expect(requestForWithSignal.mock.calls[0]?.[3]?.aborted).toBe(true);

    await act(async () => {
      pending.resolve(page([event(9, "bot-a", "bot-b")], null, INITIAL_CURSOR));
      await pending.promise;
    });
    expect(result.current.status).toBe("loading");
    expect(result.current.events).toEqual([]);
  });

  it("hands a rejected newest page to the next relay", async () => {
    const newest = event(9, "bot-a", "bot-b");
    const broken = createClient(() => Promise.reject(new Error("read failed")));
    const next = createClient(() => page([newest], null, INITIAL_CURSOR));
    const rejectRelay = vi.fn();
    const props = relayed(broken.client, noFeed, rejectRelay);
    const { result, rerender } = renderRelayed(props);

    await waitFor(() => expect(rejectRelay).toHaveBeenCalledTimes(1));
    expect(result.current.status).toBe("loading");

    rerender({ ...props, client: next.client, relayHostId: "host-b" });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.events).toEqual([normalizeCloudEvent(newest)]);
    expect(rejectRelay).toHaveBeenCalledTimes(1);
  });

  it("does not hold a read it gave up against the next relay", async () => {
    const pending = deferred<PairResponse>();
    const slow = createClient(() => pending.promise);
    const next = createClient(() => page([], null, INITIAL_CURSOR));
    const rejectRelay = vi.fn();
    const props = relayed(slow.client, noFeed, rejectRelay);
    const { result, rerender } = renderRelayed(props);
    await waitFor(() => expect(slow.requests).toHaveLength(1));

    rerender({ ...props, client: next.client, relayHostId: "host-b" });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => {
      pending.reject(new Error("read failed"));
      await expect(pending.promise).rejects.toThrow("read failed");
    });

    expect(rejectRelay).not.toHaveBeenCalled();
  });

  it("keeps the rows of a failed older page and asks the next relay for the same one", async () => {
    const newest = event(9, "bot-a", "bot-b");
    const broken = createClient((request) =>
      request.before === null
        ? page([newest], pairCursor(4), INITIAL_CURSOR)
        : Promise.reject(new Error("read failed")),
    );
    const next = createClient(() =>
      page([event(3, "bot-b", "bot-a")], null, null),
    );
    const rejectRelay = vi.fn();
    const props = relayed(broken.client, noFeed, rejectRelay);
    const { result, rerender } = renderRelayed(props);
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => result.current.loadOlder());
    await waitFor(() => expect(rejectRelay).toHaveBeenCalledTimes(1));
    expect(result.current.loadingOlder).toBe(false);
    expect(rowIds(result.current.events)).toEqual([9]);

    rerender({ ...props, client: next.client, relayHostId: "host-b" });
    act(() => result.current.loadOlder());
    await waitFor(() => expect(result.current.reachedStart).toBe(true));
    expect(next.requests.map((request) => request.before)).toEqual([
      pairCursor(4),
    ]);
  });

  it("does not reject the relay for an older read that unmounting gave up", async () => {
    const pending = deferred<PairResponse>();
    const fake = createClient((request) =>
      request.before === null
        ? page([], pairCursor(4), INITIAL_CURSOR)
        : pending.promise,
    );
    const rejectRelay = vi.fn();
    const { result, unmount } = renderRelayed(
      relayed(fake.client, noFeed, rejectRelay),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => result.current.loadOlder());
    await waitFor(() => expect(fake.requests).toHaveLength(2));

    unmount();
    await act(async () => {
      pending.reject(new Error("read failed"));
      await expect(pending.promise).rejects.toThrow("read failed");
    });

    expect(rejectRelay).not.toHaveBeenCalled();
  });

  it.each(["unreachable", "failed", "unsupported"] as const)(
    "moves a live feed that is %s to the next relay, from the cursor held",
    async (status) => {
      const fake = createClient(() =>
        page([event(9, "bot-a", "bot-b")], null, INITIAL_CURSOR),
      );
      const tail = createOpener();
      const rejectRelay = vi.fn();
      const props = relayed(fake.client, tail.opener, rejectRelay);
      const { result, rerender } = renderRelayed(props);
      await waitFor(() => expect(tail.calls).toHaveLength(1));
      act(() => tail.calls[0]?.handlers.onEvent(event(11, "bot-b", "bot-a")));

      act(() => tail.calls[0]?.handlers.onStatus(status));
      expect(rejectRelay).toHaveBeenCalledTimes(1);
      expect(rowIds(result.current.events)).toEqual([9, 11]);

      rerender({ ...props, relayHostId: "host-b" });
      expect(tail.calls.map((call) => call.hostId)).toEqual([
        "host-a",
        "host-b",
      ]);
      expect(tail.calls[1]?.readSinceCursor()).toEqual(pairCursor(11));
      expect(fake.requests).toHaveLength(1);
    },
  );

  it("hands a feed that cannot be opened to the next relay, keeping the rows", async () => {
    const fake = createClient(() =>
      page([event(9, "bot-a", "bot-b")], null, INITIAL_CURSOR),
    );
    const tail = createOpener();
    const rejectRelay = vi.fn();
    const props = relayed(
      fake.client,
      (request) => {
        if (request.hostId === "host-a") throw new Error("relay unavailable");
        return tail.opener(request);
      },
      rejectRelay,
    );
    const { result, rerender } = renderRelayed(props);
    await waitFor(() => expect(rejectRelay).toHaveBeenCalledTimes(1));
    expect(rowIds(result.current.events)).toEqual([9]);

    rerender({ ...props, relayHostId: "host-b" });
    expect(tail.calls[0]?.readSinceCursor()).toEqual(INITIAL_CURSOR);
  });

  it("falls back on an unavailable newest page and asks nothing more", async () => {
    const fake = createClient(() => UNAVAILABLE);
    const sent = vi.spyOn(fake.spine, "requestForWithSignal");
    const tail = createOpener();
    const rejectRelay = vi.fn();
    const { result } = renderRelayed(
      relayed(fake.client, tail.opener, rejectRelay),
    );
    await waitFor(() => expect(result.current.status).toBe("fallback"));

    act(() => result.current.loadOlder());
    expect(sent).toHaveBeenCalledTimes(1);
    expect(tail.calls).toHaveLength(0);
    expect(rejectRelay).not.toHaveBeenCalled();
  });

  it("falls back when one read of several is unavailable, opening no feed", async () => {
    const fake = createClient((request) =>
      isFirstRead(request) ? page([], null, INITIAL_CURSOR) : UNAVAILABLE,
    );
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, WIDE_SIDES),
    );

    await waitFor(() => expect(result.current.status).toBe("fallback"));
    expect(fake.requests).toHaveLength(2);
    expect(tail.calls).toHaveLength(0);
  });

  it("falls back on an unavailable older page, closing its feed", async () => {
    const fake = createClient((request) =>
      request.before === null
        ? page([event(9, "bot-a", "bot-b")], pairCursor(4), INITIAL_CURSOR)
        : UNAVAILABLE,
    );
    const sent = vi.spyOn(fake.spine, "requestForWithSignal");
    const tail = createOpener();
    const rejectRelay = vi.fn();
    const { result } = renderRelayed(
      relayed(fake.client, tail.opener, rejectRelay),
    );
    await waitFor(() => expect(tail.calls).toHaveLength(1));

    act(() => result.current.loadOlder());
    await waitFor(() => expect(result.current.status).toBe("fallback"));
    expect(tail.close).toHaveBeenCalledTimes(1);
    act(() => result.current.loadOlder());
    expect(sent).toHaveBeenCalledTimes(2);
    expect(rejectRelay).not.toHaveBeenCalled();
  });

  it("falls back on a host that does not serve the read, keeping its relay", async () => {
    const fake = createClient(() =>
      Promise.reject(
        new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "method not served",
          requestId: "pair-read-unserved",
          method: METHOD,
          fatalDetails: null,
        }),
      ),
    );
    const rejectRelay = vi.fn();
    const { result } = renderRelayed(relayed(fake.client, noFeed, rejectRelay));

    await waitFor(() => expect(result.current.status).toBe("fallback"));
    expect(rejectRelay).not.toHaveBeenCalled();
  });

  it("asks nothing and opens no feed for eleven chats a side", () => {
    const sides = { a: chats("a", 11), b: chats("b", 11) };
    const fake = createClient(() => page([], null, null));
    const sent = vi.spyOn(fake.spine, "requestForWithSignal");
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, sides),
    );

    expect(result.current.status).toBe("fallback");
    expect(sent).not.toHaveBeenCalled();
    expect(tail.calls).toHaveLength(0);
  });

  it("drops only the rows below a deletion frontier", async () => {
    const fake = createClient(() =>
      page(
        [6, 7, 8].map((id) => event(id, "bot-a", "bot-b")),
        null,
        INITIAL_CURSOR,
      ),
    );
    const tail = createOpener();
    const { result } = renderHook(() =>
      usePair(fake.client, tail.opener, true, SIDES),
    );
    await waitFor(() => expect(tail.calls).toHaveLength(1));

    act(() =>
      tail.calls[0]?.handlers.onSnapshot([event(10, "bot-b", "bot-a")], 12, 7),
    );
    expect(rowIds(result.current.events)).toEqual([7, 8, 10]);
    expect(result.current.status).toBe("ready");

    // A frontier that deletes nothing leaves the list the reader holds.
    const held = result.current.events;
    act(() => tail.calls[0]?.handlers.onSnapshot([], 13, 7));
    expect(result.current.events).toBe(held);
  });

  it.each([
    { a: 33, b: 1, reads: 2 },
    { a: 9, b: 9, reads: 3 },
    { a: 10, b: 10, reads: 4 },
    { a: 17, b: 4, reads: 3 },
  ])(
    "reads $a × $b chats in $reads reads that cover each combination once",
    async (size) => {
      const sides = { a: chats("a", size.a), b: chats("b", size.b) };
      const fake = createClient(() => page([], null, null));
      const { result } = renderHook(() =>
        usePair(fake.client, noFeed, true, sides),
      );
      await waitFor(() => expect(result.current.status).toBe("ready"));

      expect(fake.requests).toHaveLength(size.reads);
      for (const { sides: share } of fake.requests) {
        expect(share.a.length).toBeLessThanOrEqual(32);
        expect(share.b.length).toBeLessThanOrEqual(32);
        expect(share.a.length * share.b.length).toBeLessThanOrEqual(32);
      }
      expect(
        fake.requests
          .flatMap(({ sides: share }) => combinations(share.a, share.b))
          .sort((left, right) => left.localeCompare(right)),
      ).toEqual(combinations(sides.a, sides.b));
    },
  );

  it("gives up the other reads when one of them fails", async () => {
    const pending = deferred<PairResponse>();
    const fake = createClient((request) =>
      isFirstRead(request)
        ? Promise.reject(new Error("read failed"))
        : pending.promise,
    );
    const sent = vi.spyOn(fake.spine, "requestForWithSignal");
    const rejectRelay = vi.fn();
    renderRelayed({
      ...relayed(fake.client, noFeed, rejectRelay),
      sides: WIDE_SIDES,
    });

    await waitFor(() => expect(rejectRelay).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[1]?.[3]?.aborted).toBe(true);
  });

  it("draws only what every read has reached and asks the one least far back", async () => {
    const wide = (id: number): PairEvent => event(id, "bot-0", "bot-b");
    const narrow = (id: number): PairEvent => event(id, "bot-32", "bot-b");
    const fake = createClient((request) => {
      const first = isFirstRead(request);
      switch (request.before?.ingestVersion) {
        case undefined:
          return first
            ? page([wide(12), wide(20)], pairCursor(10), INITIAL_CURSOR)
            : page([narrow(15), narrow(30)], pairCursor(15), INITIAL_CURSOR);
        case 15:
          return page([narrow(9)], pairCursor(8), null);
        case 10:
          return page([wide(5)], null, null);
        default:
          return page([], null, null);
      }
    });
    const { result } = renderHook(() =>
      usePair(fake.client, noFeed, true, WIDE_SIDES),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    // Row 12 is older than the second read has come; row 15 is where it stands.
    expect(rowIds(result.current.events)).toEqual([15, 20, 30]);

    const older = async (drawn: number[]): Promise<void> => {
      act(() => result.current.loadOlder());
      await waitFor(() => expect(rowIds(result.current.events)).toEqual(drawn));
    };
    await older([12, 15, 20, 30]);
    await older([9, 12, 15, 20, 30]);
    expect(result.current.reachedStart).toBe(false);
    await older([5, 9, 12, 15, 20, 30]);
    expect(result.current.reachedStart).toBe(true);
    expect(
      fake.requests.slice(2).map((request) => ({
        first: isFirstRead(request),
        before: request.before?.ingestVersion,
      })),
    ).toEqual([
      { first: false, before: 15 },
      { first: true, before: 10 },
      { first: false, before: 8 },
    ]);

    act(() => result.current.loadOlder());
    expect(result.current.loadingOlder).toBe(false);
  });

  it.each([
    { first: pairCursor(40), second: pairCursor(35), opens: pairCursor(35) },
    { first: pairCursor(35), second: pairCursor(40), opens: pairCursor(35) },
    { first: null, second: pairCursor(40), opens: null },
    { first: pairCursor(40), second: null, opens: null },
  ])(
    "opens the feed at the oldest resume cursor of its reads ($first.ingestVersion, $second.ingestVersion)",
    async ({ first, second, opens }) => {
      const fake = createClient((request) =>
        page([], null, isFirstRead(request) ? first : second),
      );
      const tail = createOpener();
      renderHook(() => usePair(fake.client, tail.opener, true, WIDE_SIDES));

      await waitFor(() => expect(tail.calls).toHaveLength(1));
      expect(tail.calls[0]?.readSinceCursor()).toEqual(opens);
    },
  );
});
