import type {
  ChatSearchMessageHit,
  ChatSearchRequest,
  ChatSearchResponse,
} from "@traycer/protocol/host/chat-search/schemas";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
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
import type { ComputerClient } from "../../client";

export type Remote = NonNullable<ComputerClient["remote"]>;

/** A search without its paging. */
export type SearchBase = Omit<
  ChatSearchRequest,
  "chatCursor" | "chatLimit" | "messageCursor" | "messageLimit"
>;

export type SearchState =
  /** `failing`: the computer keeps refusing, and the search is still asking. */
  | { readonly kind: "loading"; readonly failing: boolean }
  | { readonly kind: "unsupported" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly results: ChatSearchMergedResults;
      readonly loadingMore: boolean;
      readonly moreError: Section | null;
      /** Nothing matched on a computer still reading its messages in. */
      readonly indexing: boolean;
    };
export type Section = "chats" | "messages";

export type MatchesState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly messages: readonly ChatSearchMessageHit[];
      readonly matchCount: number | null;
      readonly nextCursor: string | null;
      readonly loadingMore: boolean;
      readonly moreError: boolean;
    };

/** Work that runs only while something is subscribed to it. */
export interface Live<State> {
  get(): State;
  subscribe(listener: () => void): () => void;
}

const FAILING_AFTER = 3;
const RECHECK_MS = 10_000;
const FRESH_MS = 30_000;
const MAX_CACHED_PAGES = 40;

interface CachedPage {
  readonly at: number;
  readonly page: ChatSearchResponse;
}
// Keyed by the connection, so a sign-out or a computer switch drops its pages.
const pages = new WeakMap<Remote, Map<string, CachedPage>>();

function cacheFor(remote: Remote) {
  const known = pages.get(remote);
  if (known) return known;
  const made = new Map<string, CachedPage>();
  pages.set(remote, made);
  return made;
}

class Stopped extends Error {}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new Stopped());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop);
  });
}

/** Asks until the computer answers or gives a refusal it would only repeat. */
async function fetchPage(
  remote: Remote,
  request: ChatSearchRequest,
  signal: AbortSignal,
  fresh: boolean,
  onFailures: (count: number) => void,
): Promise<ChatSearchResponse> {
  const cache = cacheFor(remote);
  const key = JSON.stringify(request);
  const cached = cache.get(key);
  if (!fresh && cached && Date.now() - cached.at < FRESH_MS) return cached.page;
  for (let failures = 0; ;) {
    try {
      const page = await remote.session.sendUnary(
        "chat.search",
        request,
        null,
        signal,
        null,
        undefined,
        false,
        null,
      );
      if (signal.aborted) throw new Stopped();
      cache.delete(key);
      cache.set(key, { at: Date.now(), page });
      const oldest = cache.keys().next().value;
      if (cache.size > MAX_CACHED_PAGES && oldest !== undefined)
        cache.delete(oldest);
      return page;
    } catch (error) {
      if (signal.aborted) throw new Stopped();
      if (
        lastingHostRefusal(error) !== null ||
        (error instanceof HostRpcError && error.code === "E_INVALID_ARGUMENT")
      )
        throw error;
      onFailures(++failures);
      await wait(Math.min(1000 * 2 ** (failures - 1), 30_000), signal);
    }
  }
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "Search failed.";
}

function live<State>(
  initial: State,
  start: (set: (state: State) => void, signal: AbortSignal) => void,
  remote: Remote,
): Live<State> {
  let state = initial;
  let running: AbortController | null = null;
  const listeners = new Set<() => void>();
  const stop = () => {
    running?.abort();
    running = null;
    remote.signal.removeEventListener("abort", stop);
  };
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (!running && !remote.signal.aborted) {
        const controller = new AbortController();
        running = controller;
        remote.signal.addEventListener("abort", stop);
        start((next) => {
          if (controller.signal.aborted) return;
          state = next;
          for (const each of listeners) each();
        }, controller.signal);
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) stop();
      };
    },
  };
}

export interface SearchRun extends Live<SearchState> {
  /** Loads the next page of a section, or asks again for one that failed. */
  more(section: Section): void;
}

/**
 * One query's two lists. A page that comes back empty with its search not over
 * is read past by itself, and a search that found nothing on a computer still
 * indexing is asked again until it does.
 */
export function searchChats(remote: Remote, base: SearchBase): SearchRun {
  let more: SearchRun["more"] = () => undefined;
  const run = live<SearchState>(
    { kind: "loading", failing: false },
    (set, signal) => {
      let chats: ChatSearchResponse[] = [];
      let messages: ChatSearchResponse[] = [];
      let busy = true;

      // An older computer answers both lists or refuses.
      const unread = () => {
        const version = remote.unaryVersion("chat.search");
        return version?.major === 1 && version.minor >= 2 ? null : 1;
      };
      const publish = (
        loadingMore: boolean,
        moreError: Section | null,
      ): Extract<SearchState, { kind: "ready" }> => {
        const [first, ...moreChats] = chats;
        const results = mergeChatSearchPages({
          first,
          moreChats,
          moreMessages: messages.slice(1),
        });
        const found =
          results.chatMatches.length + results.messageMatches.length > 0;
        const next: Extract<SearchState, { kind: "ready" }> = {
          kind: "ready",
          results,
          loadingMore,
          moreError,
          indexing:
            !found &&
            moreError === null &&
            results.chatNextCursor === null &&
            results.messageNextCursor === null &&
            first.indexState === "partial",
        };
        set(!found && loadingMore ? { kind: "loading", failing: false } : next);
        return next;
      };
      const step = async (
        chatCursor: string | null,
        messageCursor: string | null,
      ) => {
        busy = true;
        publish(true, null);
        try {
          const page = await fetchPage(
            remote,
            {
              ...base,
              chatCursor,
              chatLimit: chatCursor ? CHAT_SEARCH_CHAT_PAGE_SIZE : unread(),
              messageCursor,
              messageLimit: messageCursor
                ? CHAT_SEARCH_MESSAGE_PAGE_SIZE
                : unread(),
            },
            signal,
            false,
            () => undefined,
          );
          if (chatCursor) chats = [...chats, page];
          if (messageCursor) messages = [...messages, page];
          return true;
        } catch (error) {
          if (!(error instanceof Stopped))
            publish(false, messageCursor ? "messages" : "chats");
          return false;
        } finally {
          busy = false;
        }
      };
      const settle = async () => {
        for (;;) {
          const chatCursor = chatSearchUnfinishedCursor(chats, "chats");
          const messageCursor = chatSearchUnfinishedCursor(
            messages,
            "messages",
          );
          if (!chatCursor && !messageCursor) return publish(false, null);
          if (!(await step(chatCursor, messageCursor))) return null;
        }
      };
      const search = async () => {
        for (let fresh = false; ; fresh = true) {
          const page = await fetchPage(
            remote,
            {
              ...base,
              chatCursor: null,
              chatLimit: CHAT_SEARCH_CHAT_PAGE_SIZE,
              messageCursor: null,
              messageLimit: CHAT_SEARCH_MESSAGE_PAGE_SIZE,
            },
            signal,
            fresh,
            (failures) => {
              if (!fresh && failures >= FAILING_AFTER)
                set({ kind: "loading", failing: true });
            },
          );
          chats = [page];
          messages = [page];
          const settled = await settle();
          busy = false;
          if (!settled?.indexing) return;
          await wait(RECHECK_MS, signal);
        }
      };
      more = (section) => {
        if (busy) return;
        const cursor =
          section === "chats"
            ? chats.at(-1)?.chatNextCursor
            : messages.at(-1)?.messageNextCursor;
        if (!cursor) return;
        void step(
          section === "chats" ? cursor : null,
          section === "messages" ? cursor : null,
        ).then((loaded) => (loaded ? settle() : null));
      };
      search().catch((error: unknown) => {
        if (error instanceof Stopped) return;
        set(
          error instanceof HostRpcError && isUnservedMethodCode(error.code)
            ? { kind: "unsupported" }
            : { kind: "error", message: messageOf(error) },
        );
      });
    },
    remote,
  );
  return { ...run, more: (section) => more(section) };
}

export interface MatchesRun extends Live<MatchesState> {
  more(): void;
}

/** Every matching message of one chat, in the query's own ranking. */
export function searchOneChat(
  remote: Remote,
  base: SearchBase,
  epicId: string,
  chatId: string,
): MatchesRun {
  let more: MatchesRun["more"] = () => undefined;
  const run = live<MatchesState>(
    { kind: "loading" },
    (set, signal) => {
      let loaded: ChatSearchResponse[] = [];
      let busy = true;
      const publish = (loadingMore: boolean, moreError: boolean) => {
        const { messages, nextCursor } = mergeChatSearchExpansionPages(loaded);
        set({
          kind: "ready",
          messages,
          matchCount:
            loaded[0].messageMatches.find(
              (match) => match.chatId === chatId && match.epicId === epicId,
            )?.matchCount ?? null,
          nextCursor,
          loadingMore,
          moreError,
        });
      };
      const load = async (from: string | null) => {
        busy = true;
        let cursor = from;
        try {
          do {
            if (loaded.length) publish(true, false);
            const page = await fetchPage(
              remote,
              {
                ...base,
                scope: { kind: "chat", epicId, chatId },
                chatCursor: null,
                chatLimit: 1,
                messageCursor: cursor,
                messageLimit: CHAT_SEARCH_EXPANSION_PAGE_SIZE,
              },
              signal,
              false,
              () => undefined,
            );
            loaded = [...loaded, page];
            cursor = chatSearchUnfinishedCursor(loaded, "messages");
          } while (cursor);
          publish(false, false);
        } catch (error) {
          if (error instanceof Stopped) return;
          if (loaded.length) publish(false, true);
          else set({ kind: "error", message: messageOf(error) });
        } finally {
          busy = false;
        }
      };
      more = () => {
        const cursor = loaded.at(-1)?.messageNextCursor;
        if (!busy && cursor) void load(cursor);
      };
      void load(null);
    },
    remote,
  );
  return { ...run, more: () => more() };
}
