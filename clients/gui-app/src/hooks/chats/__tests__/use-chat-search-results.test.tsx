/**
 * The two-section search and its paging, over the real host client and query
 * layer; only the host's answers are scripted.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  ChatSearchChatMatch,
  ChatSearchMessageMatch,
  ChatSearchRequest,
  ChatSearchResponse,
} from "@traycer/protocol/host/chat-search/schemas";
import {
  useChatSearchResults,
  type ChatSearchBaseRequest,
  type ChatSearchResults,
  type ChatSearchStatus,
} from "@/hooks/chats/use-chat-search-query";
import {
  CHAT_SEARCH_CHAT_PAGE_SIZE,
  CHAT_SEARCH_MESSAGE_PAGE_SIZE,
} from "@/lib/chat-search/chat-search-results";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";

const BASE: ChatSearchBaseRequest = {
  query: "needle",
  scope: { kind: "all-accessible-tasks" },
  tiers: null,
  roleFilter: "any",
  dateRange: null,
  harness: null,
  mode: "ranked",
};

function titled(chatId: string): ChatSearchChatMatch {
  return {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId,
    title: chatId,
    lifecycleState: "active",
    updatedAt: 1,
    mark: null,
    titleHighlights: [],
    messageMatchCount: 0,
  };
}

function matched(chatId: string): ChatSearchMessageMatch {
  return {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId,
    title: chatId,
    lifecycleState: "active",
    updatedAt: 1,
    mark: null,
    matchCount: 1,
    best: {
      messageId: `${chatId}-m1`,
      tier: "assistant",
      createdAt: 1,
      interAgent: false,
      truncated: false,
      snippet: { text: "a line", highlights: [] },
    },
    messages: [],
  };
}

function page(patch: Partial<ChatSearchResponse>): ChatSearchResponse {
  return {
    chatMatches: [],
    chatNextCursor: null,
    messageMatches: [],
    messageNextCursor: null,
    indexState: "complete",
    ...patch,
  };
}

type Host = (
  request: ChatSearchRequest,
) => ChatSearchResponse | Promise<ChatSearchResponse>;

interface SearchProps {
  readonly hostId: string;
  readonly query: string;
}

function renderSearch(host: Host, lists: "both" | "messages") {
  const queryClient = new QueryClient({
    // The hook decides whether to retry; this only says how soon.
    defaultOptions: { queries: { retryDelay: 1_000 } },
  });
  const requests: ChatSearchRequest[] = [];
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      [mockLocalHostEntry, mockRemoteHostEntry].find(
        (entry) => entry.hostId === hostId,
      ) ?? null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {
        "chat.search": (request) => {
          requests.push(request);
          return host(request);
        },
      },
    }),
  });
  hostClient.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const local = hostClient.createRequester(mockLocalHostEntry);
  const remote = hostClient.createRequester(mockRemoteHostEntry);
  const view = renderHook(
    ({ hostId, query }: SearchProps): ChatSearchResults =>
      useChatSearchResults({
        client: hostId === mockLocalHostEntry.hostId ? local : remote,
        hostId,
        base: { ...BASE, query },
        lists,
      }),
    {
      initialProps: { hostId: mockLocalHostEntry.hostId, query: "needle" },
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
  return { ...view, requests };
}

/** Lets answers, retries and the follow-ups they ask for happen. */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function readyOf(
  status: ChatSearchStatus,
): Extract<ChatSearchStatus, { readonly kind: "ready" }> {
  if (status.kind !== "ready") {
    throw new Error(`expected a ready search, got ${status.kind}`);
  }
  return status;
}

function listed(status: ChatSearchStatus) {
  const { results } = readyOf(status);
  return {
    chats: results.chatMatches.map((match) => match.chatId),
    messages: results.messageMatches.map((match) => match.chatId),
  };
}

function cursorsOf(requests: ReadonlyArray<ChatSearchRequest>) {
  return requests.map((request) => [request.chatCursor, request.messageCursor]);
}

/** A first page with a row and a next page in each section. */
function twoSections(request: ChatSearchRequest): ChatSearchResponse {
  if (request.chatCursor === "chats-2") {
    return page({ chatMatches: [titled("title-2")] });
  }
  if (request.messageCursor === "messages-2") {
    return page({ messageMatches: [matched("message-2")] });
  }
  return page({
    chatMatches: [titled("title-1")],
    chatNextCursor: "chats-2",
    messageMatches: [matched("message-1")],
    messageNextCursor: "messages-2",
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetNegotiatedManifests();
});

describe("useChatSearchResults: a search that is not over", () => {
  it("asks once for both sections' next pages and stays loading until they answer", async () => {
    vi.useFakeTimers();
    let answer: (response: ChatSearchResponse) => void = () => {
      throw new Error("no follow-up was asked");
    };
    const { result, requests } = renderSearch(
      (request) =>
        request.chatCursor === null
          ? page({ chatNextCursor: "chats-2", messageNextCursor: "messages-2" })
          : new Promise<ChatSearchResponse>((resolve) => {
              answer = resolve;
            }),
      "both",
    );
    await advance(0);

    expect(cursorsOf(requests)).toEqual([
      [null, null],
      ["chats-2", "messages-2"],
    ]);
    expect(result.current.status).toEqual({ kind: "loading", failing: false });

    answer(
      page({
        chatMatches: [titled("title-2")],
        messageMatches: [matched("message-2")],
      }),
    );
    await advance(0);

    expect(listed(result.current.status)).toEqual({
      chats: ["title-2"],
      messages: ["message-2"],
    });
    expect(requests).toHaveLength(2);
  });

  it("stops after 20 empty pages and leaves the next one to be pressed for", async () => {
    vi.useFakeTimers();
    let served = 0;
    const { result, requests } = renderSearch(() => {
      served += 1;
      return page({ messageNextCursor: `page-${served + 1}` });
    }, "both");
    await advance(1_000);

    expect(requests).toHaveLength(21);
    const cursor = readyOf(result.current.status).results.messageNextCursor;
    if (cursor === null) throw new Error("expected a cursor to press");

    act(() => {
      result.current.showMoreMessages(cursor);
    });
    await advance(0);

    expect(requests).toHaveLength(22);
    expect(requests[21].messageCursor).toBe(cursor);
  });
});

describe("useChatSearchResults: a follow-up the host refuses", () => {
  it("reports a step for both sections under messages", async () => {
    vi.useFakeTimers();
    const { result, requests } = renderSearch((request) => {
      if (request.chatCursor === null) {
        return page({
          chatNextCursor: "chats-2",
          messageNextCursor: "messages-2",
        });
      }
      throw new HostRpcError({
        code: "FORBIDDEN",
        message: "Not allowed",
        requestId: "req-1",
        method: "chat.search",
        fatalDetails: null,
      });
    }, "both");
    // Past the follow-up, so its refusal has reached the hook.
    await advance(1_000);

    expect(cursorsOf(requests)).toEqual([
      [null, null],
      ["chats-2", "messages-2"],
    ]);
    expect(readyOf(result.current.status).loadMoreError).toMatchObject({
      section: "messages",
      message: "Not allowed",
    });
  });
});

describe("useChatSearchResults: show more", () => {
  it("pages only the section that was pressed", async () => {
    vi.useFakeTimers();
    const { result, requests } = renderSearch(twoSections, "both");
    await advance(0);

    act(() => {
      result.current.showMoreChats("chats-2");
    });
    await advance(0);
    expect(listed(result.current.status)).toEqual({
      chats: ["title-1", "title-2"],
      messages: ["message-1"],
    });

    act(() => {
      result.current.showMoreMessages("messages-2");
    });
    await advance(0);
    expect(listed(result.current.status)).toEqual({
      chats: ["title-1", "title-2"],
      messages: ["message-1", "message-2"],
    });
    expect(cursorsOf(requests)).toEqual([
      [null, null],
      ["chats-2", null],
      [null, "messages-2"],
    ]);
  });

  it.each([
    { change: "a new query", next: { query: "haystack" } },
    { change: "a host switch", next: { hostId: mockRemoteHostEntry.hostId } },
  ])("drops the collected pages on $change", async ({ next }) => {
    vi.useFakeTimers();
    const { result, requests, rerender } = renderSearch(twoSections, "both");
    await advance(0);
    act(() => {
      result.current.showMoreChats("chats-2");
    });
    await advance(0);
    const previousKey = result.current.requestKey;

    rerender({
      hostId: mockLocalHostEntry.hostId,
      query: "needle",
      ...next,
    });
    await advance(0);

    expect(result.current.requestKey).not.toBe(previousKey);
    expect(cursorsOf(requests.slice(2))).toEqual([[null, null]]);
    expect(listed(result.current.status).chats).toEqual(["title-1"]);
  });

  it("drops a 1.1 host's cursor when that host is upgraded to 1.2", async () => {
    vi.useFakeTimers();
    const negotiate = (minor: number): void => {
      recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
        "chat.search": { major: 1, minor },
      });
    };
    negotiate(1);
    const { result, requests } = renderSearch(twoSections, "messages");
    await advance(0);
    act(() => {
      result.current.showMoreMessages("messages-2");
    });
    await advance(0);
    expect(cursorsOf(requests)).toEqual([
      [null, null],
      [null, "messages-2"],
    ]);

    act(() => {
      negotiate(2);
    });
    await advance(0);

    const after = requests.slice(2);
    expect(cursorsOf(after)).toEqual([[null, null]]);
    expect(after[0].chatLimit).toBeNull();
    expect(listed(result.current.status).messages).toEqual(["message-1"]);
  });
});

describe.each([
  { host: "a 1.2 host", minor: 2, unread: null },
  { host: "a 1.1 host", minor: 1, unread: 1 },
])(
  "useChatSearchResults: a list not read, against $host",
  ({ minor, unread }) => {
    function limitsOf(requests: ReadonlyArray<ChatSearchRequest>) {
      return requests.map((request) => [
        request.chatLimit,
        request.messageLimit,
      ]);
    }

    function negotiate(): void {
      recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
        "chat.search": { major: 1, minor },
      });
    }

    it(`asks ${String(unread)} of the chats for a surface that reads messages only`, async () => {
      vi.useFakeTimers();
      negotiate();
      const { result, requests } = renderSearch(twoSections, "messages");
      await advance(0);
      act(() => {
        result.current.showMoreMessages("messages-2");
      });
      await advance(0);

      expect(limitsOf(requests)).toEqual([
        [unread, CHAT_SEARCH_MESSAGE_PAGE_SIZE],
        [unread, CHAT_SEARCH_MESSAGE_PAGE_SIZE],
      ]);
    });

    it(`asks ${String(unread)} of the list a show-more page does not read`, async () => {
      vi.useFakeTimers();
      negotiate();
      const { result, requests } = renderSearch(twoSections, "both");
      await advance(0);
      act(() => {
        result.current.showMoreChats("chats-2");
      });
      await advance(0);
      act(() => {
        result.current.showMoreMessages("messages-2");
      });
      await advance(0);

      expect(limitsOf(requests)).toEqual([
        [CHAT_SEARCH_CHAT_PAGE_SIZE, CHAT_SEARCH_MESSAGE_PAGE_SIZE],
        [CHAT_SEARCH_CHAT_PAGE_SIZE, unread],
        [unread, CHAT_SEARCH_MESSAGE_PAGE_SIZE],
      ]);
    });
  },
);

describe("useChatSearchResults: a failing request", () => {
  it("is sent again past two failures, and reads as failing from the third", async () => {
    vi.useFakeTimers();
    let down = true;
    const { result, requests } = renderSearch(() => {
      if (down) throw new Error("socket dropped");
      return page({ chatMatches: [titled("title-1")] });
    }, "both");
    await advance(0);
    await advance(1_000);
    expect(requests).toHaveLength(2);
    expect(result.current.status).toEqual({ kind: "loading", failing: false });

    // Past the retry itself, so its failure has reached the hook.
    await advance(1_001);
    expect(requests).toHaveLength(3);
    expect(result.current.status).toEqual({ kind: "loading", failing: true });

    down = false;
    await advance(1_000);
    expect(listed(result.current.status).chats).toEqual(["title-1"]);
  });

  it("is an error at once when the host will refuse it again", async () => {
    vi.useFakeTimers();
    const { result, requests } = renderSearch(() => {
      throw new HostRpcError({
        code: "FORBIDDEN",
        message: "Not allowed",
        requestId: "req-1",
        method: "chat.search",
        fatalDetails: null,
      });
    }, "both");
    await advance(0);

    expect(result.current.status).toEqual({
      kind: "error",
      message: "Not allowed",
    });
    await advance(60_000);
    expect(requests).toHaveLength(1);
  });
});

describe("useChatSearchResults: a host still indexing", () => {
  it("asks again after 10 s when nothing was found, and shows what has appeared", async () => {
    vi.useFakeTimers();
    let indexed = false;
    const { result, requests } = renderSearch(
      () =>
        indexed
          ? page({ chatMatches: [titled("title-1")] })
          : page({ indexState: "partial" }),
      "both",
    );
    await advance(0);
    expect(readyOf(result.current.status).recheck).not.toBeNull();

    indexed = true;
    await advance(9_999);
    expect(requests).toHaveLength(1);
    await advance(2);

    expect(requests).toHaveLength(2);
    expect(listed(result.current.status).chats).toEqual(["title-1"]);
  });

  it("lets a recheck slower than the interval finish, with no second one beside it", async () => {
    vi.useFakeTimers();
    let asked = 0;
    const { result, requests } = renderSearch(() => {
      asked += 1;
      if (asked === 1) return page({ indexState: "partial" });
      return new Promise<ChatSearchResponse>((resolve) => {
        window.setTimeout(
          () => resolve(page({ chatMatches: [titled("title-1")] })),
          15_000,
        );
      });
    }, "both");
    await advance(0);

    // The recheck goes out at 10 s and answers at 25 s, past the next tick.
    await advance(24_000);
    expect(requests).toHaveLength(2);
    await advance(2_000);

    expect(listed(result.current.status).chats).toEqual(["title-1"]);
    expect(requests).toHaveLength(2);
  });

  it("goes on from the first page's new cursor when a recheck moves it", async () => {
    vi.useFakeTimers();
    let first = "old";
    const { result } = renderSearch(({ messageCursor }) => {
      if (messageCursor === null) {
        return page({ messageNextCursor: first, indexState: "partial" });
      }
      return messageCursor === "new"
        ? page({ messageMatches: [matched("chat-1")] })
        : page({ indexState: "partial" });
    }, "both");
    await advance(100);
    expect(readyOf(result.current.status).recheck).not.toBeNull();

    first = "new";
    await advance(10_100);

    expect(listed(result.current.status).messages).toEqual(["chat-1"]);
  });

  it("does not ask again once the index is complete", async () => {
    vi.useFakeTimers();
    const { result, requests } = renderSearch(() => page({}), "both");
    await advance(0);

    await advance(60_000);

    expect(readyOf(result.current.status).recheck).toBeNull();
    expect(requests).toHaveLength(1);
  });
});
