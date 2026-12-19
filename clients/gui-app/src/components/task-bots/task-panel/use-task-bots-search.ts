import { use, useMemo } from "react";
import { shallow } from "zustand/shallow";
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
import { useReadChatsById } from "@/hooks/chats/use-read-chats-by-id";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { taskArtifactIds } from "@/lib/bots-in-tasks";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import type { HostRpcRegistry } from "@/lib/host";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";
import {
  taskSearchIndex,
  taskSearchResults,
  type TaskSearchMessageSource,
  type TaskSearchResults,
} from "./task-bots-search-model";
import { useOpenTaskChatRows } from "./use-task-bots";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";
import { uncheckedTaskChatIds } from "@/lib/bots-in-tasks/task-chat-census";

/** The message half of the search: the one answer the panel asks for. */
export type TaskBotsMessageSearch =
  | { readonly kind: "absent" }
  | { readonly kind: "computer-needed" }
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "ready";
      /** Loads the answer's next page; `null` when it has none. */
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
 * asked once, in the conversation the person reads, which is all a bot's or a
 * thread's chat is searched in. The panel lists nothing else, so no other
 * text is asked for: its answers would all be left out, while their paging
 * and failures stood in for the panel's.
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
  const chats = useOpenTaskChatRows();
  const chatsSlice = useEpicStore((state) => state.chats);
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  const uncheckedChatIds = useEpicStore(uncheckedTaskChatIds);
  const teammates = use(TeammateTaskBotsContext);
  const ownMatches = readyMatches(ownWords.status);
  // A hit in a chat the task does not hold, such as one in an archived
  // thread, is read by id, and draws once held, as a held chat's hit does.
  const unheldHitIds = useStableValue(
    unheldHitChatIds(ownMatches, chatsSlice.byId),
    shallow,
  );
  const { store } = useOpenEpicHandle();
  useReadChatsById(store, unheldHitIds);
  // What the task holds, read once for every keystroke over it.
  const index = useMemo(
    () =>
      taskSearchIndex({
        chats,
        artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
        uncheckedChatIds,
        bots,
        teammates,
        showArchived,
      }),
    [
      artifacts,
      bots,
      chats,
      deletedArtifacts,
      showArchived,
      teammates,
      uncheckedChatIds,
    ],
  );
  const anchored = useMemo(
    () => anchoredThreads(chats, chatsSlice),
    [chats, chatsSlice],
  );
  const results = useMemo(
    () =>
      taskSearchResults(index, {
        query,
        // Read as the query changes: the row itself keeps its name live.
        threadTitles: anchoredThreadTitles(epicId, sessionHostId, anchored),
        ownWords: ownMatches,
      }),
    [anchored, epicId, index, ownMatches, query, sessionHostId],
  );
  const messages = useMemo(
    () => messageSearchOf(ownWords.status),
    [ownWords.status],
  );
  return {
    results,
    messages,
    expansionBases: { "own-words": expansionBaseOf(ownWords.status) },
    messagesUnsupported: ownWords.unsupported,
    client,
  };
}

function readyMatches(
  status: ChatSearchMessageHitsStatus,
): ReadonlyArray<ChatSearchMessageMatch> {
  return status.kind === "ready" ? status.messages : NO_MESSAGES;
}

/** The chats of `matches` the task does not hold, each once, in hit order. */
function unheldHitChatIds(
  matches: ReadonlyArray<ChatSearchMessageMatch>,
  held: ChatsSlice["byId"],
): string[] {
  const ids = new Set<string>();
  for (const match of matches) {
    if (!Object.hasOwn(held, match.chatId)) ids.add(match.chatId);
  }
  return [...ids];
}

function expansionBaseOf(
  status: ChatSearchMessageHitsStatus,
): ChatSearchBaseRequest | null {
  return status.kind === "ready" ? status.expansionBase : null;
}

/** The answer as the panel reads it: its own paging, loading and failures. */
function messageSearchOf(
  status: ChatSearchMessageHitsStatus,
): TaskBotsMessageSearch {
  switch (status.kind) {
    case "computer-needed":
    case "error":
    case "loading":
    case "absent":
      return status;
    case "ready":
      return {
        kind: "ready",
        showMore: status.showMore,
        loadingMore: status.loadingMore,
        loadMoreError: status.loadMoreError,
      };
  }
}

interface AnchoredThread {
  readonly threadId: string;
  readonly bot: TaskChatRow | undefined;
  readonly anchorMessageId: string;
}

/** The task's untitled threads that branched from a message, in task order. */
function anchoredThreads(
  chats: ReadonlyArray<TaskChatRow>,
  slice: ChatsSlice,
): ReadonlyArray<AnchoredThread> {
  const threads: AnchoredThread[] = [];
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  for (const thread of chats) {
    if (thread.title.length > 0 || thread.threadOf === null) continue;
    const anchorMessageId = Object.hasOwn(slice.byId, thread.id)
      ? (slice.byId[thread.id].anchorMessageId ?? "")
      : "";
    if (anchorMessageId.length === 0) continue;
    threads.push({
      threadId: thread.id,
      bot: byId.get(thread.threadOf),
      anchorMessageId,
    });
  }
  return threads;
}

/**
 * The names of the task's untitled threads that branched from a message, as
 * their rows name them: from the message's text while its bot's chat is open
 * here, else the untitled thread's name.
 */
function anchoredThreadTitles(
  epicId: string,
  sessionHostId: string,
  threads: ReadonlyArray<AnchoredThread>,
): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  for (const { threadId, bot, anchorMessageId } of threads) {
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
    titles.set(threadId, threadDisplayTitle("", anchorText));
  }
  return titles;
}
