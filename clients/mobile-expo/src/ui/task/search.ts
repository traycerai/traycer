import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  CHAT_SEARCH_MAX_QUERY_CHARS,
  type ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import {
  CHAT_SEARCH_BODY_MIN_QUERY_CHARS,
  CHAT_SEARCH_DEBOUNCE_MS,
} from "@/lib/chat-search/chat-search-results";
import type { ComputerClient } from "../../client";
import { searchChats, type SearchBase, type SearchState } from "../search/run";
import { useScreenActive } from "../shell/stack";
import { OpenedChats } from "./opened";

export interface MessageSearch {
  /** Null while there is no text long enough to look for. */
  readonly state: SearchState | null;
  readonly matches: readonly ChatSearchMessageMatch[];
  /** An answer is on its way, for the text as it is now. */
  readonly waiting: boolean;
  /** Null while there is nothing to open out. */
  readonly opened: OpenedChats | null;
  more(): void;
}

const NO_MATCHES: readonly ChatSearchMessageMatch[] = [];
const idle = () => () => undefined;
const nothing = () => null;

/**
 * The task's messages with these words in them, as its bots and threads draw
 * them: what the person wrote, and what a bot sent them. A computer that
 * cannot search a bot's replies answers with the person's own words alone.
 */
export function useMessageSearch(
  computer: ComputerClient,
  taskId: string,
  query: string,
): MessageSearch {
  const active = useScreenActive();
  const { remote } = computer;
  const typed = query.trim().slice(0, CHAT_SEARCH_MAX_QUERY_CHARS);
  const settled = useDebouncedValue(typed, CHAT_SEARCH_DEBOUNCE_MS);
  const wanted =
    remote !== null && typed.length >= CHAT_SEARCH_BODY_MIN_QUERY_CHARS;
  const asked = wanted ? settled : "";
  const search = useMemo(() => {
    if (remote === null || asked.length < CHAT_SEARCH_BODY_MIN_QUERY_CHARS)
      return null;
    const version = remote.unaryVersion("chat.search");
    const replies = version?.major === 1 && version.minor >= 1;
    const base: SearchBase = {
      query: asked,
      scope: { kind: "current-task", epicId: taskId },
      tiers: replies ? ["user", "reply"] : ["user"],
      roleFilter: replies ? "person" : "any",
      dateRange: null,
      harness: null,
      mode: "ranked",
    };
    return {
      run: searchChats(remote, base),
      opened: new OpenedChats(remote, base, taskId),
    };
  }, [asked, remote, taskId]);
  const run = search?.run ?? null;
  const opened = search?.opened ?? null;
  useEffect(() => () => opened?.closeAll(), [opened]);
  const state = useSyncExternalStore(
    active && run !== null ? run.subscribe : idle,
    run?.get ?? nothing,
  );
  return {
    state,
    matches:
      state?.kind === "ready" ? state.results.messageMatches : NO_MATCHES,
    waiting:
      wanted &&
      (typed !== settled ||
        state?.kind === "loading" ||
        (state?.kind === "ready" && state.loadingMore)),
    opened,
    more: () => run?.more("messages"),
  };
}
