import type {
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import type { ChatSearchMessageHitsStatus } from "@/hooks/chats/use-chat-search-message-hits";
import type { ChatSearchBaseRequest } from "@/hooks/chats/use-chat-search-query";

export function messageHit(messageId: string): ChatSearchMessageHit {
  return {
    messageId,
    tier: "user",
    createdAt: 1_700_000_000_000,
    interAgent: false,
    truncated: false,
    snippet: {
      text: "the browser guest keeps a destroyed entry",
      highlights: [],
    },
  };
}

export function messageMatch(
  chatId: string,
  // More than one match is what earns the row its expand toggle, which is the
  // only place this list keeps state a stale key could carry over.
  matchCount: number,
): ChatSearchMessageMatch {
  return {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId,
    title: `Chat ${chatId}`,
    lifecycleState: "active",
    updatedAt: 1_700_000_000_000,
    mark: null,
    matchCount,
    best: messageHit(`${chatId}-m1`),
    messages: [],
  };
}

const EXPANSION_BASE: ChatSearchBaseRequest = {
  query: "browser",
  scope: { kind: "all-accessible-tasks" },
  tiers: ["user", "reply"],
  roleFilter: "person",
  dateRange: null,
  harness: null,
  mode: "ranked",
};

export function readyStatus(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): Extract<ChatSearchMessageHitsStatus, { readonly kind: "ready" }> {
  return {
    kind: "ready",
    results: {
      chatMatches: [],
      messageMatches: messages,
      chatNextCursor: null,
      messageNextCursor: null,
    },
    expansionBase: EXPANSION_BASE,
    requestKey: "request-1",
    showMoreChats: () => {},
    showMoreMessages: () => {},
    loadingMore: false,
    loadMoreError: null,
    recheck: null,
  };
}
