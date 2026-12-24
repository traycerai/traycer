/**
 * `chat.search` for a surface that already has a query box and a host -
 * History's task search, a task's bots panel - rather than a search UI of its
 * own.
 *
 * Everything between the typed query and the rows is here: the trim and cap,
 * the debounce, the two-character body-search gate, the host gate and the
 * request's fixed fields. A surface passes its query, its host and its scope,
 * and draws what comes back.
 *
 * The dialog (`chat-search-panel.tsx`) keeps its own request building; the
 * two share the host gate ({@link useChatSearchHost}), the paging
 * ({@link useChatSearchResults}), the filters (`ChatSearchFilters`) and the
 * row rendering.
 *
 * A surface that shows title matches asks for both lists, and the host then
 * keeps a chat whose TITLE matched out of the message matches. One that does
 * not asks for the messages alone, which hold every chat they match.
 */
import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  CHAT_SEARCH_MAX_QUERY_CHARS,
  type ChatSearchDateRange,
  type ChatSearchRoleFilter,
  type ChatSearchTier,
} from "@traycer/protocol/host/chat-search/schemas";
import { useChatSearchHost } from "@/hooks/chats/use-chat-search-host";
import { useComputerNeededFor } from "@/hooks/host/use-computer-needed";
import {
  useChatSearchResults,
  type ChatSearchBaseRequest,
  type ChatSearchStatus,
} from "@/hooks/chats/use-chat-search-query";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import {
  CHAT_SEARCH_BODY_MIN_QUERY_CHARS,
  CHAT_SEARCH_DEBOUNCE_MS,
} from "@/lib/chat-search/chat-search-results";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * The scopes a surface can search in. `chat` is the dialog's own expansion
 * scope and is not one of these: a surface asks about a task or the account,
 * never about one chat.
 */
export type ChatSearchSurfaceScope =
  | { readonly kind: "current-task"; readonly epicId: string }
  | { readonly kind: "all-accessible-tasks" };

/**
 * How the search reads to a surface. `absent` is every way the question
 * cannot be asked - no query, too short, no scope, an unreachable host, a host
 * without the index - and it is one state on purpose: a surface renders
 * nothing for it, rather than an empty state that would claim the search ran.
 */
export type ChatSearchMessageHitsStatus =
  | { readonly kind: "absent" }
  /**
   * A query was typed, and the search runs on a computer this surface cannot
   * reach while Traycer cloud serves: the section offers one in place.
   */
  | { readonly kind: "computer-needed" }
  | Extract<ChatSearchStatus, { readonly kind: "loading" | "error" }>
  | (Extract<ChatSearchStatus, { readonly kind: "ready" }> & {
      /**
       * The request these rows came back for, for a chat-scoped follow-up on
       * one of them - `ChatSearchExpandedRows` re-asks with `scope: chat` and
       * needs the query and filters the rows were ranked under. Exposed rather
       * than rebuilt by the surface: this hook owns the trim, the cap and the
       * debounce, so a caller reconstructing it would ask a question one
       * keystroke away from the one it is expanding.
       */
      readonly expansionBase: ChatSearchBaseRequest;
      /** Names the request and its host, for state that belongs to the rows. */
      readonly requestKey: string;
      readonly showMoreChats: (cursor: string) => void;
      readonly showMoreMessages: (cursor: string) => void;
    });

const COMPUTER_NEEDED: ChatSearchMessageHitsStatus = {
  kind: "computer-needed",
};

interface MessageHitsArgs {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  /** Raw, as typed: the trim, cap and debounce are this hook's. */
  readonly query: string;
  /** `null` while the surface has no scope to search - absent, not empty. */
  readonly scope: ChatSearchSurfaceScope | null;
  readonly roleFilter: ChatSearchRoleFilter;
  /** Part of the request, so the caller keeps its identity between renders. */
  readonly dateRange: ChatSearchDateRange | null;
}

export function useChatSearchMessageHits(
  args: MessageHitsArgs,
): ChatSearchMessageHitsStatus {
  return useChatSearchMessageHitsIn({ ...args, tiers: null, lists: "both" })
    .status;
}

/** Message hits in `tiers`, and whether the host cannot search messages. */
export interface ChatSearchMessageHitsIn {
  readonly status: ChatSearchMessageHitsStatus;
  /**
   * The host does not serve `chat.search`: its handshake left it out, or it
   * refused the request. `status` reads `absent` either way.
   */
  readonly unsupported: boolean;
}

/**
 * {@link useChatSearchMessageHits} for a surface that searches only some
 * kinds of text (`tiers`; `null` is the host's default corpus) or no titles
 * (`lists`), and says so when the host cannot search messages at all.
 */
export function useChatSearchMessageHitsIn(
  args: MessageHitsArgs & {
    readonly tiers: ReadonlyArray<ChatSearchTier> | null;
    readonly lists: "both" | "messages";
  },
): ChatSearchMessageHitsIn {
  const { client, dateRange, hostId, lists, query, scope, tiers, roleFilter } =
    args;
  const { hostReachable, methodUnsupported } = useChatSearchHost(
    hostId,
    client,
  );
  const computerNeeded = useComputerNeededFor(hostId, "chat.search");
  // Capped at the protocol's limit as well: a pasted block past it would
  // otherwise make every request an invalid-argument error.
  const debouncedQuery = useDebouncedValue(
    query.trim().slice(0, CHAT_SEARCH_MAX_QUERY_CHARS),
    CHAT_SEARCH_DEBOUNCE_MS,
  );

  const base = useMemo<ChatSearchBaseRequest | null>(() => {
    if (
      scope === null ||
      debouncedQuery.length < CHAT_SEARCH_BODY_MIN_QUERY_CHARS ||
      !hostReachable ||
      methodUnsupported
    ) {
      return null;
    }
    return {
      query: debouncedQuery,
      scope,
      tiers: tiers === null ? null : [...tiers],
      roleFilter,
      dateRange,
      harness: null,
      mode: "ranked",
    };
  }, [
    dateRange,
    debouncedQuery,
    hostReachable,
    methodUnsupported,
    roleFilter,
    scope,
    tiers,
  ]);
  const { requestKey, showMoreChats, showMoreMessages, status } =
    useChatSearchResults({ client, hostId, base, lists });

  const asked =
    scope !== null && debouncedQuery.length >= CHAT_SEARCH_BODY_MIN_QUERY_CHARS;
  const hits = useMemo<ChatSearchMessageHitsStatus>(() => {
    if (computerNeeded) return asked ? COMPUTER_NEEDED : { kind: "absent" };
    switch (status.kind) {
      // No request in flight, and a host that answered `E_HOST_UNSUPPORTED` is
      // the same degrade as one the handshake already ruled out.
      case "idle":
      case "unsupported":
        return { kind: "absent" };
      case "loading":
      case "error":
        return status;
      case "ready": {
        // A `ready` status is the answer to a request, so there is one to
        // report. Narrowing rather than asserting keeps the unreachable arm
        // honest: with no request there are no rows to expand either.
        if (base === null) return { kind: "absent" };
        return {
          ...status,
          expansionBase: base,
          requestKey,
          showMoreChats,
          showMoreMessages,
        };
      }
    }
  }, [
    asked,
    base,
    computerNeeded,
    requestKey,
    showMoreChats,
    showMoreMessages,
    status,
  ]);
  const unsupported = methodUnsupported || status.kind === "unsupported";
  return useMemo(() => ({ status: hits, unsupported }), [hits, unsupported]);
}
