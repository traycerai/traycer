import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ChatSearchMessageHit,
  ChatSearchRequest,
  ChatSearchResponse,
} from "@traycer/protocol/host/chat-search/schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { withKnownWriters } from "@/lib/chat-search/legacy-search-writer";
import { useChatSearchServesOneList } from "@/hooks/chats/use-chat-search-host";
import { TILE_CONTENT_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import {
  CHAT_SEARCH_CHAT_PAGE_SIZE,
  CHAT_SEARCH_EXPANSION_PAGE_SIZE,
  CHAT_SEARCH_MESSAGE_PAGE_SIZE,
  chatSearchUnfinishedCursor,
  mergeChatSearchExpansionPages,
  mergeChatSearchPages,
  type ChatSearchMergedResults,
} from "@/lib/chat-search/chat-search-results";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/** Everything a search request carries except the per-section paging. */
export type ChatSearchBaseRequest = Omit<
  ChatSearchRequest,
  "chatCursor" | "chatLimit" | "messageCursor" | "messageLimit"
>;

/**
 * How a search outcome reads to the dialog. `unsupported` is a host without a
 * search index - an expected degrade, rendered as a disabled surface rather
 * than an error.
 */
export type ChatSearchStatus =
  | { readonly kind: "idle" }
  /**
   * Nothing to show yet: no answer, or answers that found nothing while the
   * search goes on. `failing` is a host that keeps failing the request, which
   * is still being sent again.
   */
  | { readonly kind: "loading"; readonly failing: boolean }
  | { readonly kind: "unsupported" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly results: ChatSearchMergedResults;
      /** A show-more page is in flight. */
      readonly loadingMore: boolean;
      /**
       * A show-more page the host refused. The pages before it stay on
       * screen; `retry` refetches just that page.
       */
      readonly loadMoreError: ChatSearchLoadMoreError | null;
      /**
       * Set when nothing was found on a host still reading messages into its
       * index, so an answer may yet appear: asks again. `null` otherwise.
       */
      readonly recheck: (() => void) | null;
    };

export interface ChatSearchLoadMoreError {
  readonly section: "chats" | "messages";
  readonly message: string;
  readonly retry: () => void;
}

/** Shared by every `chat.search` read and the chat tile's `chat.find`. */
export const CHAT_SEARCH_QUERY_OPTIONS = {
  // Sent again for as long as someone is waiting for it, ever further apart
  // (the query layer's backoff, up to 30 s): a search recovers by itself
  // rather than asking the person to. Only a refusal the host will repeat is
  // an answer.
  retry: (_failureCount: number, error: HostRpcError) =>
    lastingHostRefusal(error) === null && error.code !== "E_INVALID_ARGUMENT",
  // No placeholderData: the status carries no request identity, so a held
  // previous answer would read as THIS request's results, and a row from the
  // old query could be opened under the new one. Between two debounced
  // keystrokes the list shows loading instead.
  staleTime: 30_000,
} as const;

/** Failures of one request before the wait is put down to the host. */
const FAILING_AFTER = 3;

/** How often a search that found nothing asks a host that is still indexing. */
const RECHECK_MS = 10_000;

type ChatSearchPageResult = UseQueryResult<ChatSearchResponse, HostRpcError>;

function refusalOf(
  first: ChatSearchPageResult,
): Extract<
  ChatSearchStatus,
  { readonly kind: "unsupported" | "error" }
> | null {
  if (!first.isError) return null;
  return isUnservedMethodCode(first.error.code)
    ? { kind: "unsupported" }
    : { kind: "error", message: first.error.message };
}

/** One request past the first: where it goes on, for each section it pages. */
interface ChatSearchStep {
  readonly chatCursor: string | null;
  readonly messageCursor: string | null;
}

interface Paging {
  /** The request the steps were issued for; any other request starts over. */
  readonly key: string;
  readonly steps: ReadonlyArray<ChatSearchStep>;
}

const NO_STEPS: ReadonlyArray<ChatSearchStep> = [];

export interface ChatSearchResults {
  readonly status: ChatSearchStatus;
  /** Names the request and the host it is sent to; empty without one. */
  readonly requestKey: string;
  readonly showMoreChats: (cursor: string) => void;
  readonly showMoreMessages: (cursor: string) => void;
}

/** What the loaded pages say, and what is to be asked for instead. */
interface ChatSearchAnswer {
  readonly status: ChatSearchStatus;
  /** The steps to go on with; `null` when they are the ones asked for. */
  readonly nextSteps: ReadonlyArray<ChatSearchStep> | null;
}

/**
 * The two-section search and its paging: one more request per "show more"
 * press, and one whenever a section came back empty with its search not over
 * ({@link chatSearchUnfinishedCursor}). The pages fold through
 * {@link mergeChatSearchPages}, which also keeps every chat in one section
 * only.
 */
export function useChatSearchResults(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  /** `null` sends nothing - an empty query or a host known to lack search. */
  readonly base: ChatSearchBaseRequest | null;
  /**
   * `messages` for a surface that reads no title matches: a chat whose title
   * matches is then among the message matches. A host before `chat.search@1.2`
   * still leaves it out of them.
   */
  readonly lists: "both" | "messages";
}): ChatSearchResults {
  const { base, client, hostId, lists } = args;
  // What to ask of a list whose rows are not read. An older host refuses
  // `null`, so it is asked for as little as it takes.
  const unread = useChatSearchServesOneList(hostId) ? null : 1;
  // The host is part of the request's identity, and so is what it is asked for:
  // a cursor is a place in the ranking of the host that gave it, and another
  // version of that host may rank other chats.
  const requestKey =
    base === null ? "" : JSON.stringify([hostId, base, lists, unread]);
  const [paging, setPaging] = useState<Paging>({ key: "", steps: NO_STEPS });
  const steps = paging.key === requestKey ? paging.steps : NO_STEPS;
  const { status, nextSteps } = useHostQueries<
    HostRpcRegistry,
    "chat.search",
    ChatSearchAnswer
  >({
    client,
    requests:
      base === null
        ? []
        : [
            {
              method: "chat.search" as const,
              params: {
                ...base,
                chatCursor: null,
                chatLimit:
                  lists === "both" ? CHAT_SEARCH_CHAT_PAGE_SIZE : unread,
                messageCursor: null,
                messageLimit: CHAT_SEARCH_MESSAGE_PAGE_SIZE,
              },
            },
            // A step's answer is read only for the sections it pages.
            ...steps.map(({ chatCursor, messageCursor }) => ({
              method: "chat.search" as const,
              params: {
                ...base,
                chatCursor,
                chatLimit:
                  chatCursor === null ? unread : CHAT_SEARCH_CHAT_PAGE_SIZE,
                messageCursor,
                messageLimit:
                  messageCursor === null
                    ? unread
                    : CHAT_SEARCH_MESSAGE_PAGE_SIZE,
              },
            })),
          ],
    cacheKeyIdentity: undefined,
    options: CHAT_SEARCH_QUERY_OPTIONS,
    combine: (results) =>
      base === null
        ? { status: { kind: "idle" }, nextSteps: null }
        : answerOf(results, steps, client, hostId),
  });
  // React's "adjust state during render" idiom: the next page is asked for in
  // the same pass as the empty one that named it.
  if (nextSteps !== null) {
    setPaging({ key: requestKey, steps: nextSteps });
  }

  const rechecking = status.kind === "ready" && status.recheck !== null;
  const recheck = useEffectEvent(() => {
    if (status.kind === "ready") status.recheck?.();
  });
  useEffect(() => {
    if (!rechecking) return;
    const timer = window.setInterval(() => recheck(), RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [rechecking]);

  // Functional, against the key the cursor was shown under: a press that lands
  // after the request moved on starts the new request's paging, never appends
  // a stale cursor to it.
  const append = useCallback(
    (step: ChatSearchStep) =>
      setPaging((previous) => ({
        key: requestKey,
        steps: previous.key === requestKey ? [...previous.steps, step] : [step],
      })),
    [requestKey],
  );
  const showMoreChats = useCallback(
    (cursor: string) => append({ chatCursor: cursor, messageCursor: null }),
    [append],
  );
  const showMoreMessages = useCallback(
    (cursor: string) => append({ chatCursor: null, messageCursor: cursor }),
    [append],
  );
  return { status, requestKey, showMoreChats, showMoreMessages };
}

function answerOf(
  results: ReadonlyArray<ChatSearchPageResult>,
  steps: ReadonlyArray<ChatSearchStep>,
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
): ChatSearchAnswer {
  const [first, ...rest] = results;
  // Only the first page decides the whole surface: a later page the host
  // refused keeps what is already loaded and reports beside its section.
  const refusal = refusalOf(first);
  if (refusal !== null) return { status: refusal, nextSteps: null };
  if (first.data === undefined) {
    return { status: loadingStatus([first]), nextSteps: null };
  }
  const moreOf = (
    section: keyof ChatSearchStep,
  ): ReadonlyArray<ChatSearchResponse | undefined> =>
    rest.flatMap((result, index) =>
      steps[index][section] === null ? [] : [result.data],
    );
  const moreChats = moreOf("chatCursor");
  const moreMessages = moreOf("messageCursor");
  const merged = mergeChatSearchPages({
    first: first.data,
    moreChats,
    moreMessages,
  });
  const follow = rest.every((result) => result.data !== undefined)
    ? unfinishedStep([first.data, ...moreChats], [first.data, ...moreMessages])
    : null;
  const loadingMore =
    follow !== null ||
    rest.some((result) => result.data === undefined && !result.isError);
  const found = merged.chatMatches.length + merged.messageMatches.length > 0;
  // A recheck can move where an empty page ends. Its old next step would skip
  // what lies between, so the search goes on from the first page again.
  if (!found && !stepsFollowOn(first.data, rest, steps)) {
    return { status: loadingStatus(rest), nextSteps: NO_STEPS };
  }
  const nextSteps = follow === null ? null : [...steps, follow];
  if (!found && loadingMore) return { status: loadingStatus(rest), nextSteps };
  const loadMoreError = loadMoreErrorOf(rest, steps, client);
  const exhausted =
    !found &&
    loadMoreError === null &&
    merged.chatNextCursor === null &&
    merged.messageNextCursor === null;
  return {
    status: {
      kind: "ready",
      results: {
        ...merged,
        messageMatches: merged.messageMatches.map((match) =>
          withKnownWriters(match, hostId),
        ),
      },
      loadingMore,
      loadMoreError,
      recheck:
        exhausted && first.data.indexState === "partial"
          ? () => {
              // A search that finds nothing can outlast the interval, and must
              // not be cut off by the next one.
              for (const result of results) {
                void result.refetch({ cancelRefetch: false });
              }
            }
          : null,
    },
    nextSteps,
  };
}

/** Whether every step starts where the page before it in its section ended. */
function stepsFollowOn(
  first: ChatSearchResponse,
  rest: ReadonlyArray<ChatSearchPageResult>,
  steps: ReadonlyArray<ChatSearchStep>,
): boolean {
  let previous = { chats: first, messages: first };
  for (const [index, { chatCursor, messageCursor }] of steps.entries()) {
    const chatsFollow =
      chatCursor === null || chatCursor === previous.chats.chatNextCursor;
    const messagesFollow =
      messageCursor === null ||
      messageCursor === previous.messages.messageNextCursor;
    if (!chatsFollow || !messagesFollow) return false;
    const page = rest[index].data;
    if (page === undefined) return true;
    previous = {
      chats: chatCursor === null ? previous.chats : page,
      messages: messageCursor === null ? previous.messages : page,
    };
  }
  return true;
}

function loadingStatus(
  results: ReadonlyArray<ChatSearchPageResult>,
): Extract<ChatSearchStatus, { readonly kind: "loading" }> {
  return {
    kind: "loading",
    failing: results.some(
      (result) =>
        result.data === undefined && result.failureCount >= FAILING_AFTER,
    ),
  };
}

function unfinishedStep(
  chatPages: ReadonlyArray<ChatSearchResponse | undefined>,
  messagePages: ReadonlyArray<ChatSearchResponse | undefined>,
): ChatSearchStep | null {
  const chatCursor = chatSearchUnfinishedCursor(chatPages, "chats");
  const messageCursor = chatSearchUnfinishedCursor(messagePages, "messages");
  return chatCursor === null && messageCursor === null
    ? null
    : { chatCursor, messageCursor };
}

function loadMoreErrorOf(
  rest: ReadonlyArray<ChatSearchPageResult>,
  steps: ReadonlyArray<ChatSearchStep>,
  client: HostClient<HostRpcRegistry> | null,
): ChatSearchLoadMoreError | null {
  const index = rest.findIndex((result) => result.isError);
  const failed = index === -1 ? undefined : rest[index];
  if (failed === undefined || !failed.isError) return null;
  return {
    // A step for both sections reports once, where every surface shows it.
    section: steps[index].messageCursor === null ? "chats" : "messages",
    message: failed.error.message,
    retry: () => {
      redialRequesterHost(client);
      void failed.refetch();
    },
  };
}

export type ChatSearchExpansionStatus =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly messages: ReadonlyArray<ChatSearchMessageHit>;
      /** Total from the expansion snapshot, when its chat group is present. */
      readonly matchCount: number | null;
      readonly nextCursor: string | null;
      /** The next cursor, when the rows go on by themselves from it. */
      readonly follow: string | null;
      readonly loadingMore: boolean;
      /** A later page that failed; the rows before it stay. */
      readonly loadMoreError: ChatSearchPageError | null;
    };

/** A Retry asks the host the search is sent to to redial. */
function redialRequesterHost(client: HostClient<HostRpcRegistry> | null): void {
  const hostId = client?.getActiveHostId() ?? null;
  if (hostId !== null) redialHostForRetry(hostId);
}

export interface ChatSearchPageError {
  readonly message: string;
  /** Refetches only the failed page. */
  readonly retry: () => void;
}

function expansionPagesWithWriters(
  pages: ReadonlyArray<ChatSearchResponse | undefined>,
  client: HostClient<HostRpcRegistry> | null,
): ReadonlyArray<ChatSearchResponse | undefined> {
  const hostId = client?.getActiveHostId() ?? null;
  return pages.map(
    (page) =>
      page && {
        ...page,
        messageMatches: page.messageMatches.map((match) =>
          withKnownWriters(match, hostId),
        ),
      },
  );
}

/** A task panel expansion stays within the read that supplied the group. */
export interface ChatSearchReadScope {
  readonly ownerUserId: string;
  readonly key: string;
  readonly current: () => boolean;
  readonly signal: AbortSignal;
}

/**
 * One chat's matching message rows, the expansion of a result group: the same
 * query under `scope: chat`, paged by `messageCursor`.
 */
export function useChatSearchMessageRows(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly base: ChatSearchBaseRequest;
  readonly epicId: string;
  readonly chatId: string;
  readonly cursors: ReadonlyArray<string>;
  readonly readScope?: ChatSearchReadScope | undefined;
}): ChatSearchExpansionStatus {
  const { base, chatId, client, cursors, epicId, readScope } = args;
  const pageCursors: ReadonlyArray<string | null> = [null, ...cursors];
  return useHostQueries<
    HostRpcRegistry,
    "chat.search",
    ChatSearchExpansionStatus
  >({
    client,
    requests: pageCursors.map((cursor) => ({
      method: "chat.search" as const,
      ...(readScope && {
        dispatchSignal: readScope.signal,
        budgetMs: TILE_CONTENT_BUDGET_MS,
      }),
      params: {
        ...base,
        scope: { kind: "chat", epicId, chatId },
        // A chat scope answers no title section.
        chatCursor: null,
        chatLimit: 1,
        messageCursor: cursor,
        messageLimit: CHAT_SEARCH_EXPANSION_PAGE_SIZE,
      },
    })),
    cacheKeyIdentity: readScope?.key,
    preflight: () => {
      if (readScope && !readScope.current())
        throw hostClientUnavailableError("chat.search");
    },
    options: readScope
      ? { ...CHAT_SEARCH_QUERY_OPTIONS, retry: false, gcTime: 0 }
      : CHAT_SEARCH_QUERY_OPTIONS,
    combine: (results) => {
      // `pageCursors` always holds the first page, so there is a result 0;
      // only it decides the whole expansion. A later page that failed keeps
      // the rows already loaded and reports beside them.
      const [first, ...rest] = results;
      const failure = refusalOf(first);
      if (failure !== null) {
        return failure.kind === "error"
          ? failure
          : { kind: "error", message: "Search is unavailable on this host." };
      }
      if (first.data === undefined) return { kind: "loading" };
      const pages = results.map((result) => result.data);
      if (
        readScope &&
        (!readScope.current() ||
          pages.some((page) =>
            page?.messageMatches.some(
              (match) =>
                match.epicId !== epicId ||
                match.chatId !== chatId ||
                match.ownerUserId !== readScope.ownerUserId,
            ),
          ))
      ) {
        return {
          kind: "error",
          message: "Message search isn't available right now.",
        };
      }
      const merged = mergeChatSearchExpansionPages(
        expansionPagesWithWriters(pages, client),
      );
      // An expanded task result advances by explicit pages. A host
      // repeating its cursor must not loop or issue the same read twice.
      if (
        readScope &&
        merged.nextCursor !== null &&
        cursors.includes(merged.nextCursor)
      )
        return {
          kind: "error",
          message: "Message search isn't available right now.",
        };
      const failedIndex = rest.findIndex((result) => result.isError);
      const failed = failedIndex === -1 ? undefined : rest[failedIndex];
      return {
        kind: "ready",
        messages: merged.messages,
        matchCount:
          first.data.messageMatches.find(
            (match) => match.chatId === chatId && match.epicId === epicId,
          )?.matchCount ?? null,
        nextCursor: merged.nextCursor,
        follow: readScope
          ? null
          : chatSearchUnfinishedCursor(pages, "messages"),
        loadingMore: rest.some(
          (result) => result.data === undefined && !result.isError,
        ),
        loadMoreError:
          failed === undefined || !failed.isError
            ? null
            : {
                message: failed.error.message,
                retry: () => {
                  redialRequesterHost(client);
                  void failed.refetch();
                },
              },
      };
    },
  });
}
