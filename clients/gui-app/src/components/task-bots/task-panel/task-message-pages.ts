import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ChatSearchChatMatch,
  ChatSearchMessageMatch,
  ChatSearchRequest,
} from "@traycer/protocol/host/chat-search/schemas";
import type { ChatSearchBaseRequest } from "@/hooks/chats/use-chat-search-query";
import {
  CHAT_SEARCH_MESSAGE_PAGE_SIZE,
  CHAT_SEARCH_MAX_EMPTY_PAGES,
  chatSearchGroupKey,
  conversationSearchFilters,
} from "@/lib/chat-search/chat-search-results";
import { withKnownWriters } from "@/lib/chat-search/legacy-search-writer";
import type { HostRpcRegistry } from "@/lib/host";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";

export interface SearchPeer {
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry>;
  readonly current: () => boolean;
  readonly signal: AbortSignal;
  readonly key: string;
}

export interface MessagePage {
  readonly base: ChatSearchBaseRequest;
  readonly matches: readonly ChatSearchMessageMatch[];
  readonly partial: boolean;
  readonly next: Step | null;
}

// Older computers always return both sections. An exhausted section is
// ignored even if the other cursor makes the host send page one again.
interface Step {
  readonly titles: string | null | undefined;
  readonly messages: string | null | undefined;
  readonly minor: number;
  readonly details: readonly ChatSearchChatMatch[];
  readonly detailCursor: string | null;
}

export function firstStep(hostId: string): Step {
  const version = readNegotiatedMethodVersion(hostId, "chat.search");
  const minor = version ? Math.min(2, version.minor) : 2;
  return {
    minor,
    titles: minor < 2 ? null : undefined,
    messages: null,
    details: [],
    detailCursor: null,
  };
}

export function unsupportedSearch(error: unknown): boolean {
  return error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED";
}

function requestPage(
  peer: SearchPeer,
  params: ChatSearchRequest,
  minor: number,
  signal: AbortSignal,
) {
  if (!peer.current() || peer.signal.aborted || signal.aborted)
    throw new Error("Search source changed");
  return peer.client.requestWithOptions("chat.search", params, {
    requiredHostMethodVersion: {
      method: "chat.search",
      version: { major: 1, minor },
    },
    idempotencyKey: null,
    responseTimeoutMs: null,
    signal,
    dispatchSignal: guardHostDispatch(
      signal,
      () => !signal.aborted && peer.current(),
    ),
  });
}

function groupMatches(
  a: ChatSearchChatMatch | ChatSearchMessageMatch,
  b: ChatSearchMessageMatch,
) {
  return chatSearchGroupKey(a) === chatSearchGroupKey(b);
}

function nextPage(step: Step): Step | null {
  return step.details.length ||
    step.messages !== undefined ||
    step.titles !== undefined
    ? step
    : null;
}

/** One cursor advance, or the exact chat behind a pre-1.2 title count. */
async function advance(input: PageRead, step: Step): Promise<MessagePage> {
  const { peer, epicId, query, signal } = input;
  const { minor, titles, messages, details, detailCursor } = step;
  const base: ChatSearchBaseRequest = {
    query,
    scope: { kind: "current-task", epicId },
    ...conversationSearchFilters(minor >= 1, "any"),
    dateRange: null,
    harness: null,
    mode: "ranked",
  };
  const detail = details.at(0);
  const page = await requestPage(
    peer,
    {
      ...base,
      scope: detail
        ? { kind: "chat", epicId, chatId: detail.chatId }
        : base.scope,
      chatCursor: detail ? null : (titles ?? null),
      chatLimit: minor >= 2 ? null : CHAT_SEARCH_MESSAGE_PAGE_SIZE,
      messageCursor: detail ? detailCursor : (messages ?? null),
      messageLimit: CHAT_SEARCH_MESSAGE_PAGE_SIZE,
    },
    minor,
    signal,
  );
  const partial = page.indexState === "partial";
  if (detail) {
    const match = page.messageMatches.find((row) => groupMatches(detail, row));
    const follow = match === undefined ? page.messageNextCursor : null;
    // The index may have changed since the title count. An exhausted
    // detail is a gap, not a failed read. Continue with the next title
    // and let Retry refresh counts from page one.
    return {
      base,
      matches: match ? [match] : [],
      partial: partial || (match === undefined && follow === null),
      next: nextPage({
        ...step,
        detailCursor: follow,
        details: follow === null ? details.slice(1) : details,
      }),
    };
  }
  const continuation = (
    cursor: string | null | undefined,
    next: string | null,
  ) => (cursor === undefined ? undefined : (next ?? undefined));
  return {
    base,
    partial,
    matches: messages === undefined ? [] : page.messageMatches,
    next: nextPage({
      minor,
      titles: continuation(titles, page.chatNextCursor),
      messages: continuation(messages, page.messageNextCursor),
      details:
        titles === undefined
          ? []
          : page.chatMatches.filter(
              (row) => row.epicId === epicId && row.messageMatchCount > 0,
            ),
      detailCursor: null,
    }),
  };
}

/** Stay on the last successful cursor if a later read fails. */
interface PageRead {
  peer: SearchPeer;
  epicId: string;
  query: string;
  signal: AbortSignal;
  step: Step;
  readonly visited: Set<string>;
  accept: (page: MessagePage) => void;
}
// Each host has two independent streams before 1.2. A repeated cursor
// cannot advance the section, even if the other section is still moving.
function rememberCursors(step: Step, seen: Set<string>) {
  const detail = step.details.at(0);
  const cursors = detail
    ? [[chatSearchGroupKey(detail), step.detailCursor]]
    : [
        ["title", step.titles],
        ["message", step.messages],
      ];
  const keys = cursors.flatMap(([group, cursor]) =>
    cursor === null || cursor === undefined
      ? []
      : [JSON.stringify([group, cursor])],
  );
  if (keys.some((key) => seen.has(key)))
    throw new Error("Repeated search cursor");
  for (const key of keys) seen.add(key);
}

export async function readTaskPages(input: PageRead) {
  const { peer, signal, accept } = input;
  let step = input.step;
  for (let count = 0; count <= CHAT_SEARCH_MAX_EMPTY_PAGES; count++) {
    let page: MessagePage;
    try {
      page = await advance(input, step);
    } catch (error) {
      // A cold request asks for 1.2 with a handshake floor. The transport
      // refuses before dispatch on an older host; use its actual contract.
      const older = firstStep(peer.hostId);
      if (count !== 0 || step.messages !== null || older.minor >= step.minor)
        throw error;
      page = await advance(input, older);
    }
    if (signal.aborted || !peer.current()) return;
    if (page.next) {
      // A failed step can be retried with the same input cursor.
      const next = page.next;
      if (step.details.length === 0)
        rememberCursors({ ...next, details: [] }, input.visited);
      else if (next.detailCursor !== null) rememberCursors(next, input.visited);
    }
    accept({
      ...page,
      matches: page.matches.map((match) =>
        match.epicId === input.epicId
          ? withKnownWriters(match, peer.hostId)
          : match,
      ),
    });
    if (
      !page.next ||
      (page.matches.length > 0 && page.next.details.length === 0)
    )
      return;
    step = page.next;
  }
}
