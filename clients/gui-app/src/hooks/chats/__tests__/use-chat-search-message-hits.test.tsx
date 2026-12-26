import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import {
  useChatSearchMessageHits,
  type ChatSearchSurfaceScope,
} from "@/hooks/chats/use-chat-search-message-hits";
import type {
  ChatSearchBaseRequest,
  ChatSearchStatus,
  useChatSearchResults,
} from "@/hooks/chats/use-chat-search-query";
import type { ChatSearchMergedResults } from "@/lib/chat-search/chat-search-results";

const methodSupport = vi.hoisted(() => ({ current: true as boolean | null }));
const searchMinor = vi.hoisted(() => ({ current: 1 }));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => methodSupport.current,
  useHostMethodSchemaVersion: () => ({
    major: 1,
    minor: searchMinor.current,
  }),
}));

const readiness = vi.hoisted(() => ({
  current: {
    hostId: "host-1",
    requestContextUserId: "user-1",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
  },
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => readiness.current,
}));

vi.mock("@/hooks/ui/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T) => value,
}));

const useChatSearchResultsMock = vi.hoisted(() =>
  vi.fn<typeof useChatSearchResults>(),
);
vi.mock("@/hooks/chats/use-chat-search-query", () => ({
  useChatSearchResults: useChatSearchResultsMock,
}));

function setReachable(reachable: boolean) {
  methodSupport.current = reachable ? true : null;
  readiness.current = {
    hostId: "host-1",
    requestContextUserId: "user-1",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: reachable,
  };
}

function messageHit(input: {
  readonly messageId: string;
}): ChatSearchMessageHit {
  return {
    messageId: input.messageId,
    tier: "assistant",
    createdAt: Date.now(),
    interAgent: false,
    truncated: false,
    snippet: { text: "snippet text", highlights: [] },
  };
}

function messageMatch(input: {
  readonly chatId: string;
}): ChatSearchMessageMatch {
  return {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId: input.chatId,
    title: `title-${input.chatId}`,
    lifecycleState: "active",
    updatedAt: Date.now(),
    mark: null,
    matchCount: 1,
    best: messageHit({ messageId: `${input.chatId}-m1` }),
    messages: [],
  };
}

function mergedResults(
  input: Partial<ChatSearchMergedResults>,
): ChatSearchMergedResults {
  return {
    chatMatches: [],
    messageMatches: [],
    chatNextCursor: null,
    messageNextCursor: null,
    ...input,
  };
}

interface HitsProps {
  readonly hostId: string | null;
  readonly query: string;
  readonly scope: ChatSearchSurfaceScope | null;
}

function renderMessageHits(initialProps: HitsProps) {
  return renderHook(
    (props: HitsProps) =>
      useChatSearchMessageHits({
        client: null,
        hostId: props.hostId,
        query: props.query,
        scope: props.scope,
      }),
    { initialProps },
  );
}

const showMoreChats = (): void => {};
const showMoreMessages = (): void => {};

function serveStatus(status: ChatSearchStatus): void {
  useChatSearchResultsMock.mockReturnValue({
    status,
    requestKey: "request-1",
    showMoreChats,
    showMoreMessages,
  });
}

function latestCall(): {
  readonly hostId: string | null;
  readonly base: ChatSearchBaseRequest | null;
} {
  const call = useChatSearchResultsMock.mock.lastCall;
  if (call === undefined) throw new Error("expected the search to be asked");
  return call[0];
}

const VALID_SCOPE: ChatSearchSurfaceScope = {
  kind: "current-task",
  epicId: "epic-1",
};

afterEach(() => {
  cleanup();
  useChatSearchResultsMock.mockReset();
  searchMinor.current = 1;
  setReachable(true);
});

describe("useChatSearchMessageHits: absent gates", () => {
  it("is absent when the trimmed query is shorter than 2 characters", () => {
    serveStatus({ kind: "idle" });

    const { result } = renderMessageHits({
      hostId: "host-1",
      query: "a",
      scope: VALID_SCOPE,
    });

    expect(result.current).toEqual({ kind: "absent" });
    expect(latestCall().base).toBeNull();
  });

  it("is absent when the host is unreachable, even with a long query", () => {
    serveStatus({ kind: "idle" });
    setReachable(false);

    const { result } = renderMessageHits({
      hostId: "host-1",
      query: "hello world",
      scope: VALID_SCOPE,
    });

    expect(result.current).toEqual({ kind: "absent" });
    expect(latestCall().base).toBeNull();
  });

  it("is absent when the host answered the handshake without chat.search", () => {
    serveStatus({ kind: "idle" });
    methodSupport.current = false;

    const { result } = renderMessageHits({
      hostId: "host-1",
      query: "hello world",
      scope: VALID_SCOPE,
    });

    expect(result.current).toEqual({ kind: "absent" });
    expect(latestCall().base).toBeNull();
  });

  it("is absent when the surface has no scope", () => {
    serveStatus({ kind: "idle" });

    const { result } = renderMessageHits({
      hostId: "host-1",
      query: "hello world",
      scope: null,
    });

    expect(result.current).toEqual({ kind: "absent" });
    expect(latestCall().base).toBeNull();
  });

  it("is absent when the query hook reports the host as unsupported", () => {
    serveStatus({ kind: "unsupported" });

    const { result } = renderMessageHits({
      hostId: "host-1",
      query: "hello world",
      scope: VALID_SCOPE,
    });

    expect(result.current).toEqual({ kind: "absent" });
  });
});

describe("useChatSearchMessageHits: pass-through statuses", () => {
  it("passes loading through, with whether the host is failing it", () => {
    serveStatus({ kind: "loading", failing: true });

    const { result } = renderMessageHits({
      hostId: "host-1",
      query: "hello world",
      scope: VALID_SCOPE,
    });

    expect(result.current).toEqual({ kind: "loading", failing: true });
  });

  it("passes an error through", () => {
    serveStatus({ kind: "error", message: "Host went away" });

    const { result } = renderMessageHits({
      hostId: "host-1",
      query: "hello world",
      scope: VALID_SCOPE,
    });

    expect(result.current).toEqual({
      kind: "error",
      message: "Host went away",
    });
  });
});

describe("useChatSearchMessageHits: ready shape", () => {
  it("carries both sections, the request they answer and both continuations", () => {
    const results = mergedResults({
      messageMatches: [messageMatch({ chatId: "c1" })],
      messageNextCursor: "c1",
    });
    serveStatus({
      kind: "ready",
      results,
      loadingMore: false,
      loadMoreError: null,
      recheck: null,
    });

    const { result } = renderMessageHits({
      hostId: "host-1",
      query: "hello world",
      scope: VALID_SCOPE,
    });

    expect(result.current).toEqual({
      kind: "ready",
      results,
      loadingMore: false,
      loadMoreError: null,
      recheck: null,
      requestKey: "request-1",
      showMoreChats,
      showMoreMessages,
      // The base a chat-scoped expansion re-asks with is the one these rows
      // were ranked under, not one the surface rebuilt from the raw query.
      expansionBase: latestCall().base,
    });
  });
});

describe("useChatSearchMessageHits: fixed request fields", () => {
  it.each([
    { minor: 1, tiers: ["user", "reply"], roleFilter: "person" },
    { minor: 0, tiers: ["user"], roleFilter: "human" },
  ])(
    "asks a chat.search@1.$minor host for $tiers as $roleFilter",
    ({ minor, tiers, roleFilter }) => {
      searchMinor.current = minor;
      serveStatus({ kind: "idle" });

      renderMessageHits({
        hostId: "host-1",
        query: "hello world",
        scope: VALID_SCOPE,
      });

      expect(latestCall().base).toMatchObject({ tiers, roleFilter });
    },
  );

  it("sends a ranked, undated request with the trimmed query and the forwarded scope", () => {
    serveStatus({ kind: "idle" });

    renderMessageHits({
      hostId: "host-1",
      query: "  hello world  ",
      scope: VALID_SCOPE,
    });

    const base = latestCall().base;
    if (base === null) {
      throw new Error("expected a request to have been sent");
    }
    expect(base.mode).toBe("ranked");
    expect(base.dateRange).toBeNull();
    expect(base.harness).toBeNull();
    expect(base.query).toBe("hello world");
    expect(base.scope).toEqual(VALID_SCOPE);
    // The host is part of what a page cursor belongs to.
    expect(latestCall().hostId).toBe("host-1");
  });
});
