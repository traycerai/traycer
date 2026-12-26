/**
 * What chat find asks `chat.find`, and when it asks for more, over the real
 * host client and query layer and a real open task; only the host's answers
 * are scripted.
 */
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  createHostRpcTierPlan,
  NO_SERVING_PEER_DECISION,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { ChatLocateRowArgs } from "@/hooks/chats/use-chat-locate-row";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  CHAT_FIND_MAX_PAGE_SIZE,
  type ChatFindRequest,
  type ChatFindResponse,
} from "@traycer/protocol/host/chat-find/schemas";
import {
  CHAT_FIND_INDEX_ABSENT,
  CHAT_FIND_INDEX_MAX_PAGES,
  type ChatFindIndexDemand,
} from "@/components/chat/chat-find-index";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useChatFindIndexHits } from "@/hooks/chats/use-chat-find-index-hits";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";

const methodSupport = vi.hoisted(() => ({
  served: new Set<string>(),
  poolServed: true,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: (hostId: string | null, method: string) =>
    (hostId !== POOL_HOST_ID || methodSupport.poolServed) &&
    methodSupport.served.has(method),
}));

const HIT = { messageId: "m-old", createdAt: 1 };

function demandOf(query: string, pages: number): ChatFindIndexDemand {
  return { search: { query, matchCase: false }, pages };
}

const SCOPE: CourierChatScope = {
  taskId: "epic-1",
  chatId: "chat-1",
  hostId: mockLocalHostEntry.hostId,
  botChatId: "chat-1",
  botName: "Deploy bot",
  botTitle: "Deploy bot",
  canCreateThread: true,
};

type View = Pick<
  Parameters<typeof useChatFindIndexHits>[0],
  "corpus" | "drawsNames"
>;

const FOCUSED: View = { corpus: "conversation", drawsNames: true };

/** The task the chat is in, with one other bot for a search to name. */
function openTask() {
  warmEpic("epic-1", [
    chatProjection("chat-1", { title: "Deploy bot", chatKind: "bot" }),
    chatProjection("peer-1", { title: "The Needle bot", chatKind: "bot" }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek("epic-1");
  if (handle === null) throw new Error("task is not warm");
  return handle;
}

function renderFindHits(
  host: (
    request: ChatFindRequest,
  ) => ChatFindResponse | Promise<ChatFindResponse>,
  initialDemand: ChatFindIndexDemand,
  options: View & {
    readonly stream?: ChatLocateRowArgs["poolStream"];
    readonly onFetch?: () => void;
  },
) {
  const { stream, onFetch, ...view } = options;
  const task = openTask();
  const queryClient = new QueryClient();
  if (onFetch !== undefined) {
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "fetch") onFetch();
    });
  }
  const requests: ChatFindRequest[] = [];
  const pool = poolHostDirectoryEntry("wss://pool.test/rpc");
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-1",
    handlers: {
      "chat.find": (request) => {
        requests.push(request);
        return host(request);
      },
    },
  });
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    routing: {
      plan: createHostRpcTierPlan(pool),
      selectedHostId: () => mockLocalHostEntry.hostId,
      serving: () => NO_SERVING_PEER_DECISION,
    },
    findHostById: (hostId) => {
      if (hostId === POOL_HOST_ID) return pool;
      return hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null;
    },
    messenger,
  });
  hostClient.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = hostClient.createRequester(mockLocalHostEntry);
  const rendered = renderHook(
    ({
      demand,
      poolStream,
    }: {
      readonly demand: ChatFindIndexDemand;
      readonly poolStream?: ChatLocateRowArgs["poolStream"];
    }) =>
      useChatFindIndexHits({
        client,
        hostId: mockLocalHostEntry.hostId,
        epicId: "epic-1",
        chatId: "chat-1",
        ...view,
        ...(poolStream === undefined ? {} : { poolStream }),
        demand,
      }),
    {
      initialProps: { demand: initialDemand, poolStream: stream },
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <EpicSessionContext value={task}>
            <CourierChatScopeContext value={SCOPE}>
              {props.children}
            </CourierChatScopeContext>
          </EpicSessionContext>
        </QueryClientProvider>
      ),
    },
  );
  return { ...rendered, requests, calls: messenger.calls };
}

/** Lets answers, and the follow-ups they ask for, happen. */
async function advance(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
}

describe("useChatFindIndexHits", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    methodSupport.served = new Set(["chat.find"]);
    methodSupport.poolServed = true;
  });

  afterEach(() => {
    cleanup();
    coolAllEpics();
    vi.useRealTimers();
  });

  it("restarts from uncached page one on a changed head, even at the page limit", async () => {
    let first = true;
    const { requests, result } = renderFindHits(
      ({ cursor }) => {
        if (cursor !== null)
          return { hits: [], nextCursor: "restart." + "A".repeat(43) };
        const messageId = first ? "removed" : "appended";
        first = false;
        return {
          hits: [{ ...HIT, messageId }],
          nextCursor: messageId === "removed" ? "old" : null,
        };
      },
      demandOf("needle", 2),
      {
        ...FOCUSED,
        stream: {
          tileInstanceId: "tile",
          subscriptionId: "live",
          readCurrent: () => "live",
        },
      },
    );
    await advance();
    expect(requests.map((r) => r.cursor)).toEqual([null, "old", null]);
    expect(result.current).toMatchObject({
      kind: "ready",
      hits: [{ messageId: "appended" }],
      pages: 1,
    });
  });
  it("bounds repeated head restarts and never sends a restart marker back", async () => {
    const { requests, result } = renderFindHits(
      ({ cursor }) =>
        cursor === null
          ? { hits: [], nextCursor: "old" }
          : { hits: [], nextCursor: "restart." + "B".repeat(43) },
      demandOf("needle", 1),
      {
        ...FOCUSED,
        stream: {
          tileInstanceId: "tile",
          subscriptionId: "live",
          readCurrent: () => "live",
        },
      },
    );
    await advance();
    expect(requests.map((r) => r.cursor)).toEqual([null, "old", null, "old"]);
    expect(result.current).toBe(CHAT_FIND_INDEX_ABSENT);
  });

  it("drops the cached page and its cursor on reconnect and ignores an old pending page after switching to a computer", async () => {
    const demand = demandOf("needle", 1);
    let current = "one";
    const stream = () => ({
      tileInstanceId: "tile",
      subscriptionId: current,
      readCurrent: () => current,
    });
    const pending = Promise.withResolvers<ChatFindResponse>();
    const { result, requests, calls, rerender } = renderFindHits(
      ({ cursor }) => {
        if (cursor !== null) return pending.promise;
        return { hits: [{ ...HIT, messageId: current }], nextCursor: "older" };
      },
      demand,
      { ...FOCUSED, stream: stream() },
    );
    await advance();
    expect(result.current).toMatchObject({
      kind: "ready",
      hits: [{ messageId: "one" }],
    });
    expect(calls[0].authority.endpoint.hostId).toBe(POOL_HOST_ID);
    rerender({ demand: demandOf("needle", 2), poolStream: stream() });
    await advance();
    expect(requests.map((r) => r.cursor)).toEqual([null, "older"]);
    const queued = calls[1].authority.abortSignal;
    expect(hostDispatchIsCurrent(queued)).toBe(true);
    current = "two";
    expect(hostDispatchIsCurrent(queued)).toBe(false);
    rerender({ demand, poolStream: stream() });
    await advance();
    expect(requests.map((r) => r.cursor)).toEqual([null, "older", null]);
    expect(result.current).toMatchObject({
      kind: "ready",
      hits: [{ messageId: "two" }],
    });
    rerender({ demand: demandOf("needle", 2), poolStream: stream() });
    await advance();
    current = "computer";
    rerender({ demand, poolStream: undefined });
    await advance();
    pending.resolve({ hits: [HIT], nextCursor: null });
    await advance();
    expect(calls.map((c) => c.authority.endpoint.hostId)).toEqual([
      POOL_HOST_ID,
      POOL_HOST_ID,
      POOL_HOST_ID,
      POOL_HOST_ID,
      mockLocalHostEntry.hostId,
    ]);
    expect(result.current).toMatchObject({
      kind: "ready",
      hits: [{ messageId: "computer" }],
    });
  });

  it("cancels a page when its pool subscription closes between render and dispatch", async () => {
    let current: string | null = "one";
    const { calls } = renderFindHits(
      () => ({ hits: [HIT], nextCursor: null }),
      demandOf("needle", 1),
      {
        ...FOCUSED,
        stream: {
          tileInstanceId: "tile",
          subscriptionId: current,
          readCurrent: () => current,
        },
        onFetch: () => {
          current = null;
        },
      },
    );
    await advance();
    expect(current).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("keeps the loaded scan alone when the pool lacks Find even if the computer supports it", async () => {
    methodSupport.poolServed = false;
    const { result, calls } = renderFindHits(
      () => ({ hits: [HIT], nextCursor: null }),
      demandOf("needle", 1),
      {
        ...FOCUSED,
        stream: {
          tileInstanceId: "tile",
          subscriptionId: "open",
          readCurrent: () => "open",
        },
      },
    );
    await advance();
    expect(calls).toHaveLength(0);
    expect(result.current).toBe(CHAT_FIND_INDEX_ABSENT);
  });

  it("follows empty pages until one has hits", async () => {
    const { result, requests } = renderFindHits(
      (request) => {
        if (request.cursor === null) return { hits: [], nextCursor: "c1" };
        if (request.cursor === "c1") return { hits: [], nextCursor: "c2" };
        return { hits: [HIT], nextCursor: "c3" };
      },
      demandOf("needle", 1),
      FOCUSED,
    );
    await advance();

    expect(requests.map((request) => request.cursor)).toEqual([
      null,
      "c1",
      "c2",
    ]);
    expect(result.current).toMatchObject({
      kind: "ready",
      hits: [HIT],
      pages: 3,
      more: true,
      loadingMore: false,
    });
  });

  it("stops following empty pages at the page cap", async () => {
    let served = 0;
    const { result, requests } = renderFindHits(
      () => {
        served += 1;
        return { hits: [], nextCursor: `c${served}` };
      },
      demandOf("needle", 1),
      FOCUSED,
    );
    await advance();

    expect(requests).toHaveLength(CHAT_FIND_INDEX_MAX_PAGES);
    expect(result.current).toMatchObject({
      kind: "ready",
      hits: [],
      pages: CHAT_FIND_INDEX_MAX_PAGES,
      more: true,
      loadingMore: false,
    });
  });

  it("does not follow a page with hits until the demand grows", async () => {
    const { rerender, requests } = renderFindHits(
      (request) => ({
        hits: [HIT],
        nextCursor: request.cursor === null ? "c1" : null,
      }),
      demandOf("needle", 1),
      FOCUSED,
    );
    await advance();
    expect(requests).toHaveLength(1);

    rerender({ demand: demandOf("needle", 2), poolStream: undefined });
    await advance();

    expect(requests.map((request) => request.cursor)).toEqual([null, "c1"]);
  });

  it.each<{
    readonly drawsNames: boolean;
    readonly ids: ReadonlyArray<string>;
  }>([
    { drawsNames: true, ids: ["peer-1"] },
    { drawsNames: false, ids: [] },
  ])(
    "sends the query as typed, its case setting and, by whether names are drawn ($drawsNames), ids",
    async ({ drawsNames, ids }) => {
      // A folded old chat draws names, though it asks for the transcript.
      const { requests } = renderFindHits(
        () => ({ hits: [], nextCursor: null }),
        { search: { query: " Needle ", matchCase: true }, pages: 1 },
        { corpus: "transcript", drawsNames },
      );
      await advance();

      expect(requests).toEqual([
        {
          epicId: "epic-1",
          chatId: "chat-1",
          corpus: "transcript",
          query: " Needle ",
          matchCase: true,
          ids,
          cursor: null,
          limit: CHAT_FIND_MAX_PAGE_SIZE,
        },
      ]);
    },
  );

  it("does not send a query of one character besides spaces", async () => {
    const { result, rerender, requests } = renderFindHits(
      () => ({ hits: [], nextCursor: null }),
      demandOf("  a  ", 1),
      FOCUSED,
    );
    await advance();
    expect(requests).toEqual([]);
    expect(result.current).toBe(CHAT_FIND_INDEX_ABSENT);

    rerender({ demand: demandOf("  ab  ", 1), poolStream: undefined });
    await advance();
    expect(requests.map((request) => request.query)).toEqual(["  ab  "]);
  });

  it("does not ask a host that does not serve chat.find", async () => {
    methodSupport.served = new Set(["chat.search"]);
    const { result, requests } = renderFindHits(
      () => ({ hits: [HIT], nextCursor: null }),
      demandOf("needle", 1),
      FOCUSED,
    );
    await advance();

    expect(requests).toEqual([]);
    expect(result.current).toBe(CHAT_FIND_INDEX_ABSENT);
  });
});
