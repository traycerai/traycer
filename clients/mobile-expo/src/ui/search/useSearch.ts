import { useMemo, useSyncExternalStore } from "react";
import {
  CHAT_SEARCH_MAX_QUERY_CHARS,
  type ChatSearchDateRange,
  type ChatSearchRoleFilter,
} from "@traycer/protocol/host/chat-search/schemas";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { CHAT_SEARCH_DEBOUNCE_MS } from "@/lib/chat-search/chat-search-results";
import type { ComputerClient } from "../../client";
import {
  searchChats,
  searchOneChat,
  type MatchesRun,
  type MatchesState,
  type Remote,
  type SearchBase,
  type SearchRun,
  type SearchState,
} from "./run";
import { searchSample } from "./sample";

export interface SearchQuestion {
  /** As typed. */
  query: string;
  /** Null searches every task the person can open. */
  taskId: string | null;
  role: ChatSearchRoleFilter;
  dates: ChatSearchDateRange | null;
  /** The shortest query worth asking about. */
  minLength: number;
  /** Stops the search while its screen is covered. */
  paused: boolean;
}

export interface Search {
  /** Null while there is nothing to ask. */
  readonly base: SearchBase | null;
  readonly state: SearchState | null;
  readonly more: SearchRun["more"];
  /** The typed text has not been asked about yet. */
  readonly waiting: boolean;
}

const idle = () => () => undefined;
const nothing = () => null;

export function useSearch(
  computer: ComputerClient,
  { query, taskId, role, dates, minLength, paused }: SearchQuestion,
): Search {
  const typed = query.trim().slice(0, CHAT_SEARCH_MAX_QUERY_CHARS);
  const settled = useDebouncedValue(typed, CHAT_SEARCH_DEBOUNCE_MS);
  // Clearing the field empties the list at once.
  const asked = typed.length < minLength ? "" : settled;
  const from = dates?.from ?? null;
  const base = useMemo<SearchBase | null>(
    () =>
      asked.length < minLength
        ? null
        : {
            query: asked,
            scope: taskId
              ? { kind: "current-task", epicId: taskId }
              : { kind: "all-accessible-tasks" },
            tiers: null,
            roleFilter: role,
            dateRange: from === null ? null : { from, to: null },
            harness: null,
            mode: "ranked",
          },
    [asked, minLength, taskId, role, from],
  );
  const run = useMemo<SearchRun | null>(
    () =>
      !base
        ? null
        : computer.remote
          ? searchChats(computer.remote, base)
          : searchSample(computer, base),
    [computer, base],
  );
  const state = useSyncExternalStore(
    run && !paused ? run.subscribe : idle,
    run?.get ?? nothing,
  );
  return {
    base,
    state,
    more: (section) => run?.more(section),
    waiting: typed.length >= minLength && typed !== settled,
  };
}

/** One chat's matches, asked for once `open` and kept while mounted. */
export function useMatches(
  remote: Remote | null,
  base: SearchBase,
  epicId: string,
  chatId: string,
): { state: MatchesState; more: () => void } {
  const run = useMemo<MatchesRun | null>(
    () => remote && searchOneChat(remote, base, epicId, chatId),
    [remote, base, epicId, chatId],
  );
  const state = useSyncExternalStore(
    run?.subscribe ?? idle,
    run?.get ?? nothing,
  );
  return {
    state: state ?? { kind: "error", message: "Search is unavailable." },
    more: () => run?.more(),
  };
}
