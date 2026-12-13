import { use, useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ChatSearchMessageMatch,
  ChatSearchRoleFilter,
  ChatSearchTier,
} from "@traycer/protocol/host/chat-search/schemas";
import { anchorTextIn } from "@/components/courier/use-thread-anchor-text";
import { useChatSearchServesPersonView } from "@/hooks/chats/use-chat-search-host";
import {
  useChatSearchMessageHitsIn,
  type ChatSearchMessageHitsStatus,
  type ChatSearchSurfaceScope,
} from "@/hooks/chats/use-chat-search-message-hits";
import type {
  ChatSearchBaseRequest,
  ChatSearchPageError,
} from "@/hooks/chats/use-chat-search-query";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import { taskArtifactIds } from "@/lib/bots-in-tasks";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import type { HostRpcRegistry } from "@/lib/host";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";
import {
  taskSearchResults,
  type TaskSearchMessageSource,
  type TaskSearchResults,
} from "./task-bots-search-model";
import { useOpenTaskChatRows } from "./use-task-bots";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";
import { uncheckedTaskChatIds } from "@/lib/bots-in-tasks/task-chat-census";

/** The message half of the search, both of its answers read as one. */
export type TaskBotsMessageSearch =
  | { readonly kind: "absent" }
  | { readonly kind: "computer-needed" }
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "ready";
      /** Loads the next page of each answer that has one; `null` for none. */
      readonly showMore: (() => void) | null;
      readonly loadingMore: boolean;
      readonly loadMoreError: ChatSearchPageError | null;
    };

export interface TaskBotsSearch {
  readonly results: TaskSearchResults;
  readonly messages: TaskBotsMessageSearch;
  /** The request each answer was ranked under, for expanding one of its hits. */
  readonly expansionBases: Readonly<
    Record<TaskSearchMessageSource, ChatSearchBaseRequest | null>
  >;
  /** The task's host cannot search messages: not offered, or refused. */
  readonly messagesUnsupported: boolean;
  readonly client: HostClient<HostRpcRegistry> | null;
}

const NO_MESSAGES: ReadonlyArray<ChatSearchMessageMatch> = [];

interface ConversationSearch {
  readonly tiers: ReadonlyArray<ChatSearchTier>;
  readonly roleFilter: ChatSearchRoleFilter;
}

/**
 * A bot's and a thread's chat as the bots view draws it: what the person
 * wrote and what the bot sent them. Never the bot's own prose, tool output,
 * or what other agents sent it.
 */
const PERSON_VIEW: ConversationSearch = {
  tiers: ["user", "reply"],
  roleFilter: "person",
};

/**
 * The same chats on a host that cannot search the bot's replies: the text
 * the person wrote, as before that host learned to.
 */
const OWN_WORDS: ConversationSearch = { tiers: ["user"], roleFilter: "any" };

/**
 * The open task's chats matching `query`: titles here, from one character,
 * and message text on the task's own session host, from two. Messages are
 * asked twice, in the Agents panel's search's request: once in the
 * conversation the person reads, which is all a bot's or a thread's chat is
 * searched in, and once in the host's default text, for every other chat.
 */
export function useTaskBotsSearch(input: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly query: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly showArchived: boolean;
}): TaskBotsSearch {
  const { epicId, sessionHostId, query, bots, showArchived } = input;
  const client = useEpicSessionHostClient();
  const scope = useMemo<ChatSearchSurfaceScope>(
    () => ({ kind: "current-task", epicId }),
    [epicId],
  );
  const conversation = useChatSearchServesPersonView(sessionHostId)
    ? PERSON_VIEW
    : OWN_WORDS;
  const ownWords = useChatSearchMessageHitsIn({
    client,
    hostId: sessionHostId,
    query,
    scope,
    tiers: conversation.tiers,
    roleFilter: conversation.roleFilter,
  });
  const allText = useChatSearchMessageHitsIn({
    client,
    hostId: sessionHostId,
    query,
    scope,
    tiers: null,
    roleFilter: "any",
  });
  const chats = useOpenTaskChatRows();
  const chatsSlice = useEpicStore((state) => state.chats);
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  const uncheckedChatIds = useEpicStore(uncheckedTaskChatIds);
  const teammates = use(TeammateTaskBotsContext);
  const ownMatches = readyMatches(ownWords.status);
  const allMatches = readyMatches(allText.status);
  const results = useMemo(
    () =>
      taskSearchResults({
        query,
        chats,
        artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
        uncheckedChatIds,
        bots,
        teammates,
        showArchived,
        // Read as the query changes: the row itself keeps its name live.
        threadTitles: anchoredThreadTitles(
          epicId,
          sessionHostId,
          chats,
          chatsSlice,
        ),
        ownWords: ownMatches,
        allText: allMatches,
      }),
    [
      allMatches,
      artifacts,
      bots,
      chats,
      chatsSlice,
      deletedArtifacts,
      uncheckedChatIds,
      epicId,
      ownMatches,
      query,
      sessionHostId,
      showArchived,
      teammates,
    ],
  );
  const messages = useMemo(
    () => combinedMessages(ownWords.status, allText.status),
    [allText.status, ownWords.status],
  );
  return {
    results,
    messages,
    expansionBases: {
      "own-words": expansionBaseOf(ownWords.status),
      "all-text": expansionBaseOf(allText.status),
    },
    messagesUnsupported: ownWords.unsupported || allText.unsupported,
    client,
  };
}

function readyMatches(
  status: ChatSearchMessageHitsStatus,
): ReadonlyArray<ChatSearchMessageMatch> {
  return status.kind === "ready" ? status.messages : NO_MESSAGES;
}

function expansionBaseOf(
  status: ChatSearchMessageHitsStatus,
): ChatSearchBaseRequest | null {
  return status.kind === "ready" ? status.expansionBase : null;
}

/**
 * The two answers as one: a computer it needs or a failure in either is the
 * whole answer's, it waits while either does, and it is settled once neither
 * waits.
 */
function combinedMessages(
  ownWords: ChatSearchMessageHitsStatus,
  allText: ChatSearchMessageHitsStatus,
): TaskBotsMessageSearch {
  const both = [ownWords, allText];
  if (both.some((status) => status.kind === "computer-needed")) {
    return { kind: "computer-needed" };
  }
  for (const status of both) {
    if (status.kind === "error") return status;
  }
  if (both.some((status) => status.kind === "loading")) {
    return { kind: "loading" };
  }
  const ready = both.flatMap((status) =>
    status.kind === "ready" ? [status] : [],
  );
  if (ready.length === 0) return { kind: "absent" };
  const pages = ready.flatMap((status) =>
    status.showMore === null ? [] : [status.showMore],
  );
  const loadMoreError =
    ready.find((status) => status.loadMoreError !== null)?.loadMoreError ??
    null;
  return {
    kind: "ready",
    showMore:
      pages.length === 0
        ? null
        : () => {
            for (const page of pages) page();
          },
    loadingMore: ready.some((status) => status.loadingMore),
    loadMoreError,
  };
}

/**
 * The names of the task's untitled threads that branched from a message, as
 * their rows name them: from the message's text while its bot's chat is open
 * here, else the untitled thread's name.
 */
function anchoredThreadTitles(
  epicId: string,
  sessionHostId: string,
  chats: ReadonlyArray<TaskChatRow>,
  slice: ChatsSlice,
): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  for (const thread of chats) {
    if (thread.title.length > 0 || thread.threadOf === null) continue;
    const anchorMessageId = Object.hasOwn(slice.byId, thread.id)
      ? (slice.byId[thread.id].anchorMessageId ?? "")
      : "";
    if (anchorMessageId.length === 0) continue;
    const bot = byId.get(thread.threadOf);
    const handle =
      bot === undefined
        ? null
        : getChatSessionRegistry().peek(
            epicId,
            bot.id,
            bot.hostId ?? sessionHostId,
          );
    const anchorText =
      handle === null
        ? null
        : anchorTextIn(handle.store.getState().messages, anchorMessageId);
    titles.set(thread.id, threadDisplayTitle("", anchorText));
  }
  return titles;
}
