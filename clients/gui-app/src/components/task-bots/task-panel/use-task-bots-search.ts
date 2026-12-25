import { use, useCallback, useMemo, useSyncExternalStore } from "react";
import type { StoreApi } from "zustand";
import { shallow } from "zustand/shallow";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ChatSearchMessageMatch,
  ChatSearchRoleFilter,
  ChatSearchTier,
} from "@traycer/protocol/host/chat-search/schemas";
import { useChatSearchServesPersonView } from "@/hooks/chats/use-chat-search-host";
import {
  useChatTitleSearch,
  type ChatTitleSearch,
  type ChatTitleSearchScope,
} from "@/hooks/chats/use-chat-title-search";
import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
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
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useReadChatsById } from "@/hooks/chats/use-read-chats-by-id";
import {
  CHAT_READ_WAIT_MS,
  chatLookupVerdict,
  subscribeChatLookupVerdicts,
} from "@/lib/chats/ensure-chats-held";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { censusOf, type TaskChatRole } from "@/lib/bots-in-tasks";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  ConfirmedChatDeletion,
  OpenEpicState,
} from "@/stores/epics/open-epic/store";
import {
  EMPTY_PROJECTED_SLICES,
  EMPTY_RECORD_STAND_INS,
  type ChatRetractions,
  type ChatsSlice,
} from "@/stores/epics/open-epic/types";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";
import {
  servedTaskSearchResults,
  servedTitleMatches,
  taskSearchIndex,
  taskSearchResults,
  type ServedTitleMatches,
  type ServedTitlesPending,
  type TaskSearchMessageSource,
  type TaskSearchResults,
} from "./task-bots-search-model";
import { useOpenTaskChatRows, useOpenTaskHoldings } from "./use-task-bots";
import {
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
} from "./use-teammate-task-bots";

/** The message half of the search: the one answer the panel asks for. */
export type TaskBotsMessageSearch =
  | { readonly kind: "absent" }
  | { readonly kind: "computer-needed" }
  | { readonly kind: "loading"; readonly failing: boolean }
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
  /**
   * The title half: `unserved` where the panel matches the held titles
   * itself, else the host's answer for them.
   */
  readonly titles: ChatTitleSearch;
  /**
   * The host names a chat the panel may yet draw without another request: a
   * teammate's while the cloud list is being read, or one of the person's
   * own the task has yet to hold or answer for, for as long as a click waits
   * for a chat's read ({@link CHAT_READ_WAIT_MS}).
   */
  readonly titlesPending: boolean;
  /**
   * The host names a chat of the person's own the task has not come to hold
   * or answer for within that wait: the search cannot say nothing matches.
   * It draws if the task comes to.
   */
  readonly titlesUnshown: boolean;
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
const NO_TITLE_MATCHES: ServedTitleMatches = {
  matches: [],
  awaitsTeammates: false,
  awaitedOwn: [],
};
const NOTHING_PENDING: ServedTitlesPending = {
  awaitsTeammates: false,
  awaitedOwn: [],
};
const NO_RESULTS: TaskSearchResults = { inBots: [], other: [] };
/** What the search reads of a task whose session is not open yet: nothing. */
const NO_CENSUS = censusOf({ chatIds: [], uncheckedChatIds: [] });
const NO_RETRACTIONS: ChatRetractions = {};
const NO_DELETIONS: ReadonlyArray<ConfirmedChatDeletion> = [];

/** The panel lists bots and threads, so its titles are searched in those. */
const TITLE_ROLES: ReadonlyArray<TaskChatRole> = ["bot", "thread"];
const UNARCHIVED_SCOPES: ReadonlyArray<ChatTitleSearchScope> = ["exclude"];
const ALL_SCOPES: ReadonlyArray<ChatTitleSearchScope> = ["exclude", "only"];
/** How many title matches a page of the host's answer holds. */
const TITLE_PAGE_ROWS = 25;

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

/** The open task's store and its session, or neither while no session is open. */
function useOpenTaskSession() {
  const store = useMaybeOpenEpicHandle()?.store ?? null;
  return {
    store,
    sessionFence: store?.getState().ingestFenceIdentity ?? null,
  };
}

/**
 * The open task's chats matching `query`: titles from one character, and
 * message text on the task's own session host, from two. Messages are asked
 * once, in the conversation the person reads, which is all a bot's or a
 * thread's chat is searched in. The panel lists nothing else, so no other
 * text is asked for: its answers would all be left out, while their paging
 * and failures stood in for the panel's.
 *
 * Titles are asked of the session host where it answers title searches: its
 * bots and threads, unarchived ones and then, while archived ones show,
 * archived ones, in the host's order. Elsewhere the panel matches the titles
 * it holds, its teammates' included, and waits while the task is still
 * reading a wider list than it holds.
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
  const viewerUserId = useCloudChatViewerId();
  const { store, sessionFence } = useOpenTaskSession();
  const readsUnheld = useMaybeEpicStore(
    (state) => state.chatListCoverage !== "whole",
    false,
  );
  const widening = useMaybeEpicStore(
    (state) =>
      state.requestedChatListCoverage === "whole" &&
      state.chatListCoverage === "unarchived",
    false,
  );
  const epoch = useMaybeEpicStore((state) => state.chatListCoverageEpoch, 0);
  const titles = useChatTitleSearch({
    coverage: { epoch, pending: widening },
    client,
    epicId,
    viewerUserId,
    sessionFence,
    text: query,
    listsEmptyText: false,
    // The panel's search mounts with each search: one opening.
    opening: 0,
    roles: TITLE_ROLES,
    scopes: showArchived ? ALL_SCOPES : UNARCHIVED_SCOPES,
    limit: TITLE_PAGE_ROWS,
  });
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
    // Titles are matched above, or here over what the panel lists.
    lists: "messages",
  });
  const chats = useOpenTaskChatRows();
  const { uncheckedChatIds } = useOpenTaskHoldings();
  const census = useMaybeEpicStore(taskChatCensus, NO_CENSUS);
  const teammates = use(TeammateTaskBotsContext);
  const threadsOfOwnBots = use(TeammateThreadsOfOwnBotsContext);
  // Whether the list the teammates come from is being read, its first time or
  // again: watched in the cache its own reader fills, asking nothing itself.
  const cloudList = useCloudChatList({
    client,
    taskId: epicId,
    enabled: false,
  });
  const teammatesLate = cloudList.fetchStatus !== "idle";
  const heldById = useMaybeEpicStore(
    (state) => state.chats.byId,
    EMPTY_PROJECTED_SLICES.chats.byId,
  );
  const retracted = useMaybeEpicStore(
    (state) => state.chatRetractions,
    NO_RETRACTIONS,
  );
  const deleted = useMaybeEpicStore(
    (state) => state.confirmedChatDeletions,
    NO_DELETIONS,
  );
  const provisional = useMaybeEpicStore(
    (state) => state.recordStandIns.provisionalChatSourceHosts,
    EMPTY_RECORD_STAND_INS.provisionalChatSourceHosts,
  );
  // A lost offer can precede the whole-list request. Held titles alone
  // cannot prove a match or an empty result until that list arrives.
  const served = titles.kind !== "unserved";
  const waitingForList = widening || (!served && readsUnheld);
  const ownMatches = waitingForList
    ? NO_MESSAGES
    : readyMatches(ownWords.status);
  // A hit in a chat the task does not hold, such as one in an archived
  // thread, is read by id, and draws once held, as a held chat's hit does.
  const unheldHitIds = useStableValue(
    unheldHitChatIds(ownMatches, heldById),
    shallow,
  );
  useReadChatsById(store, unheldHitIds);
  // Whether a served hit's chat may yet draw ({@link hitAwaitsPlacement}):
  // until it does, or cannot be shown, the hit says nothing of whether
  // anything matches.
  const hitReadsOut = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        store === null
          ? () => undefined
          : subscribeChatLookupVerdicts(store, listener),
      [store],
    ),
    () =>
      served &&
      store !== null &&
      ownMatches.some((match) =>
        hitAwaitsPlacement(store, match, viewerUserId),
      ),
  );
  // What the task holds, read once for every keystroke over it. Where a host
  // answers the search, a chat a replaced session still shows is not this
  // session's: nothing is drawn as it, or under it, until the session answers.
  const index = useMemo(
    () =>
      taskSearchIndex({
        chats: served ? answeredFor(chats, provisional) : chats,
        uncheckedChatIds,
        bots: served
          ? bots.filter((bot) => !Object.hasOwn(provisional, bot.chat.id))
          : bots,
        teammates,
        threadsOfOwnBots,
        showArchived,
      }),
    [
      bots,
      chats,
      provisional,
      served,
      showArchived,
      teammates,
      threadsOfOwnBots,
      uncheckedChatIds,
    ],
  );
  const { results, pending } = useMemo(() => {
    if (waitingForList) {
      return { results: NO_RESULTS, pending: NOTHING_PENDING };
    }
    if (titles.kind === "unserved") {
      return {
        results: taskSearchResults(index, {
          query,
          ownWords: ownMatches,
        }),
        pending: NOTHING_PENDING,
      };
    }
    const matched =
      titles.kind === "ready"
        ? servedTitleMatches({
            query,
            census,
            rows: titles.rows,
            subjects: index.subjects,
            chats,
            teammates,
            threadsOfOwnBots,
            viewerUserId,
            sessionHostId,
            readsUnheld,
            showArchived,
            retracted,
            deleted,
            provisional,
          })
        : NO_TITLE_MATCHES;
    return {
      results: servedTaskSearchResults(index, {
        titles: matched.matches,
        ownWords: ownMatches,
        messageHostId: sessionHostId,
        viewerUserId,
      }),
      pending: matched,
    };
  }, [
    census,
    chats,
    deleted,
    index,
    ownMatches,
    provisional,
    query,
    readsUnheld,
    retracted,
    sessionHostId,
    showArchived,
    teammates,
    threadsOfOwnBots,
    titles,
    viewerUserId,
    waitingForList,
  ]);
  const messages = useMemo(
    () => messageSearchOf(ownWords.status),
    [ownWords.status],
  );
  // Chats of the person's own a host named that the task has yet to answer
  // for (a title the task, listing every chat, does not hold, a hit in a chat
  // a replaced session still shows, or one in a chat still being read by id)
  // are waited on as a click waits on a read, once for the search while any
  // is outstanding, then shown as matches that could not be shown.
  const awaitsOwn =
    pending.awaitedOwn.length > 0 ||
    hitReadsOut ||
    (served &&
      ownMatches.some((match) => Object.hasOwn(provisional, match.chatId)));
  const ownWaitOver = useLoadDeadline(
    awaitsOwn ? JSON.stringify([query, showArchived]) : null,
    CHAT_READ_WAIT_MS,
  );
  const ownWaiting = awaitsOwn && !ownWaitOver;
  return {
    results,
    titles,
    titlesPending:
      (pending.awaitsTeammates && teammatesLate) ||
      ownWaiting ||
      waitingForList,
    titlesUnshown: ownWaitOver,
    messages: waitingForList ? { kind: "loading", failing: false } : messages,
    expansionBases: { "own-words": expansionBaseOf(ownWords.status) },
    messagesUnsupported: ownWords.unsupported,
    client,
  };
}

/**
 * Whether the chat of a hit the task does not hold may yet draw: its read by
 * id is out or failed, or the read found the person's own chat and the task
 * has yet to take it in. Another person's chat, which the task never takes
 * in, or a read that finds no chat under the id settles it.
 */
function hitAwaitsPlacement(
  store: StoreApi<OpenEpicState>,
  match: ChatSearchMessageMatch,
  viewerUserId: string,
): boolean {
  if (Object.hasOwn(store.getState().chats.byId, match.chatId)) return false;
  switch (chatLookupVerdict(store, match.chatId)) {
    case "unknown":
    case "failed":
      return true;
    case "held":
      return match.ownerUserId === viewerUserId;
    case "gone":
    case "notChat":
      return false;
  }
}

/** The task's chats less those a replaced session still shows. */
function answeredFor(
  chats: ReadonlyArray<TaskChatRow>,
  provisional: Readonly<Record<string, unknown>>,
): ReadonlyArray<TaskChatRow> {
  return chats.filter((chat) => !Object.hasOwn(provisional, chat.id));
}

function readyMatches(
  status: ChatSearchMessageHitsStatus,
): ReadonlyArray<ChatSearchMessageMatch> {
  return status.kind === "ready" ? status.results.messageMatches : NO_MESSAGES;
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
    case "ready": {
      const { loadMoreError, results, showMoreMessages } = status;
      const cursor = results.messageNextCursor;
      return {
        kind: "ready",
        showMore: cursor === null ? null : () => showMoreMessages(cursor),
        loadingMore: status.loadingMore,
        loadMoreError:
          loadMoreError?.section === "messages" ? loadMoreError : null,
      };
    }
  }
}
