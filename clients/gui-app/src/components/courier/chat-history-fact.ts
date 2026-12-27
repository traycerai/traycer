import { createContext, use, useCallback, useSyncExternalStore } from "react";
import type {
  ChatHistoryFact,
  ChatKind,
  ChatOldHistory,
} from "@traycer/protocol/host/epic/chat-records";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  useChatCreatedHere,
  useFreshChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import {
  isNewTaskBotPending,
  useNewTaskBotsVersion,
} from "@/lib/bots-in-tasks/new-task-bot";
import { useHostRunsOlderTraycer } from "@/lib/bots-in-tasks/older-computer";
import { chatNoun } from "@/lib/display-title";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  createReportIssueContext,
  type ReportIssueContext,
} from "@/lib/report-issue-context";
import {
  effectiveChatRole,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * A new task's first chat drawn before its task opens, from the message Send
 * saved: the chat, and the host it was sent to.
 */
export interface OpeningBot {
  /** Only images in this window's own first message may reuse their paste previews. */
  readonly previews?: {
    readonly messageId: string;
    readonly urls: ReadonlyMap<string, string>;
  } | null;
  readonly chatId: string;
  readonly hostId: string;
}

/** The new task's first chat drawn here before its task opens, or `null`. */
export const OpeningBotContext = createContext<OpeningBot | null>(null);

/** The live or published chat session handle mounted by `ChatTileSessionView`. */
export const ChatSessionHandleContext =
  createContext<ChatSessionStoreHandle | null>(null);

export interface PublishedCloudChatHistoryInfo {
  readonly chatId: string;
  readonly chatKind?: ChatKind | undefined;
  readonly threadOf?: string | undefined;
  readonly oldHistory?: ChatOldHistory | undefined;
  /** The full transcript was on screen before the cloud stated any of this. */
  readonly drawnBefore?: boolean | undefined;
  readonly restartRead?: (() => void) | undefined;
}

/**
 * What the cloud states of the chat `ChatTileSessionView` draws, for a
 * published copy and for a colleague's or a team's live chat with no record in
 * the task.
 */
export const PublishedCloudChatHistoryContext =
  createContext<PublishedCloudChatHistoryInfo | null>(null);

export function chatHistoryUnavailableReportContext(
  chatKind: ChatTitleKind,
): ReportIssueContext {
  const noun = chatNoun(chatKind);
  return createReportIssueContext({
    title: `Couldn't verify this ${noun}'s earlier history`,
    message: `Couldn't verify this ${noun}'s earlier history. Its messages stay readable, and it can't be forked or cloned.`,
    code: "chat-history:no-evidence",
    source: "chat-history",
  });
}

const NEW_HISTORY_FACT: ChatHistoryFact = { version: 1, state: "new" };
const PENDING_HISTORY_FACT: ChatHistoryFact = { version: 1, state: "pending" };

function rowOldHistoryOf(
  state: OpenEpicState,
  chatId: string,
): ChatOldHistory | null {
  if (!Object.hasOwn(state.chats.byId, chatId)) return null;
  return state.chats.byId[chatId].oldHistory ?? null;
}

function rowCommittedKindOf(state: OpenEpicState, chatId: string): boolean {
  if (!Object.hasOwn(state.chats.byId, chatId)) return false;
  const chat = state.chats.byId[chatId];
  return chat.chatKind !== undefined || chat.threadOf !== undefined;
}

function rowHostIdOf(state: OpenEpicState, chatId: string): string | null {
  return Object.hasOwn(state.chats.byId, chatId)
    ? state.chats.byId[chatId].hostId
    : null;
}

function matchingCloudContextOf(
  context: PublishedCloudChatHistoryInfo | null,
  chatId: string,
): PublishedCloudChatHistoryInfo | null {
  return context !== null && context.chatId === chatId ? context : null;
}

function cloudHasCommittedKind(
  cloudChat: PublishedCloudChatHistoryInfo | null,
): boolean {
  if (cloudChat === null) return false;
  return cloudChat.chatKind !== undefined || cloudChat.threadOf !== undefined;
}

/** What the chat's session says, `null` for a chat that has none here. */
function useLiveSessionWord<T>(
  chatId: string,
  epicId: string | null,
  hostId: string | null,
  read: (state: ChatSessionState) => T,
): T | null {
  const contextHandle = use(ChatSessionHandleContext);
  const boundHandle =
    contextHandle !== null && contextHandle.chatId === chatId
      ? contextHandle
      : null;

  const resolveHandle = useCallback((): ChatSessionStoreHandle | null => {
    if (boundHandle !== null) return boundHandle;
    if (epicId === null || hostId === null || hostId.length === 0) return null;
    return getChatSessionRegistry().peek(epicId, chatId, hostId);
  }, [boundHandle, chatId, epicId, hostId]);

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (boundHandle !== null) {
        return boundHandle.store.subscribe(onChange);
      }
      if (epicId === null || hostId === null || hostId.length === 0) {
        return () => undefined;
      }
      const sessions = getChatSessionRegistry();
      let watched: ChatSessionStoreHandle | null = null;
      let unwatchStore = (): void => undefined;
      const syncHandle = (): void => {
        const next = sessions.peek(epicId, chatId, hostId);
        if (next === watched) return;
        unwatchStore();
        watched = next;
        unwatchStore =
          next === null ? () => undefined : next.store.subscribe(onChange);
      };
      syncHandle();
      const unwatchRegistry = sessions.subscribe(() => {
        syncHandle();
        onChange();
      });
      return () => {
        unwatchStore();
        unwatchRegistry();
      };
    },
    [boundHandle, chatId, epicId, hostId],
  );

  return useSyncExternalStore(subscribe, () => {
    const handle = resolveHandle();
    return handle === null ? null : read(handle.store.getState());
  });
}

function statedHistory(state: ChatSessionState): ChatHistoryFact | null {
  return state.history?.value ?? null;
}

function sessionKeepsWholeText(state: ChatSessionState): boolean {
  return state.historyIsDue || effectiveChatRole(state).kind === "agent";
}

/**
 * Whether the chat's own computer keeps all of its text on the screen, also
 * where the task's list has a bot already: it still states a worker, or not
 * yet what becomes of the text of one that has just changed.
 */
export function useKeepsWholeText(chatId: string): boolean {
  const epicId = useMaybeEpicStore((s) => s.epicId, null);
  const hostId = useChatHistoryHostId(chatId);
  return (
    useLiveSessionWord(chatId, epicId, hostId, sessionKeepsWholeText) === true
  );
}

function useOptimisticCreateHistory(
  chatId: string,
  tabHostId: string | null,
  laneHostId: string | null,
  rowHasCommittedKind: boolean,
): "fresh" | "fork" | null {
  const createdHere = useChatCreatedHere(chatId);
  const freshCreatedHere = useFreshChatCreatedHere(chatId);
  useNewTaskBotsVersion();
  const laneHostRunsOlder = useHostRunsOlderTraycer(laneHostId ?? "");
  const openingBot = use(OpeningBotContext);
  const openingHostRunsOlder = useHostRunsOlderTraycer(
    openingBot?.hostId ?? "",
  );
  const opening = openingBot?.chatId === chatId && !openingHostRunsOlder;
  const pendingNewTaskBot = useMaybeEpicStore(
    (s) =>
      !Object.hasOwn(s.chats.byId, chatId) &&
      !laneHostRunsOlder &&
      isNewTaskBotPending(tabHostId ?? laneHostId, s.epicId, chatId),
    false,
  );
  if (opening || pendingNewTaskBot) return "fresh";
  if (!createdHere || rowHasCommittedKind || laneHostRunsOlder) return null;
  return freshCreatedHere ? "fresh" : "fork";
}

function selectResolvedChatHistoryFact(input: {
  readonly liveHistory: ChatHistoryFact | null;
  readonly cloudChat: PublishedCloudChatHistoryInfo | null;
  readonly rowOldHistory: ChatOldHistory | null;
  readonly optimisticCreate: "fresh" | "fork" | null;
  readonly hasCommittedKind: boolean;
}): ChatHistoryFact | null {
  if (input.liveHistory !== null) return input.liveHistory;
  if (input.cloudChat?.oldHistory !== undefined)
    return input.cloudChat.oldHistory;
  if (input.rowOldHistory !== null) return input.rowOldHistory;
  if (input.optimisticCreate === "fresh") return NEW_HISTORY_FACT;
  if (input.hasCommittedKind || input.optimisticCreate === "fork") {
    return PENDING_HISTORY_FACT;
  }
  return null;
}

/** The serving host id for `chatId`'s live history fact, or `null`. */
export function useChatHistoryHostId(chatId: string): string | null {
  const tabHostId = use(TabHostContext);
  const laneHostId = useEpicSessionHostId();
  const rowHostId = useMaybeEpicStore((s) => rowHostIdOf(s, chatId), null);
  return tabHostId ?? rowHostId ?? laneHostId;
}

/**
 * The resolved history fact for `chatId` across the live `chat.subscribe`
 * stream, published cloud copy metadata, the open task's chat projection, and
 * this window's optimistic fresh creates. Returns `null` only when the chat
 * has no committed kind yet.
 */
export function useResolvedChatHistoryFact(
  chatId: string,
): ChatHistoryFact | null {
  const tabHostId = use(TabHostContext);
  const laneHostId = useEpicSessionHostId();
  const epicId = useMaybeEpicStore((s) => s.epicId, null);
  const liveHistory = useLiveSessionWord(
    chatId,
    epicId,
    useChatHistoryHostId(chatId),
    statedHistory,
  );
  const cloudChat = matchingCloudContextOf(
    use(PublishedCloudChatHistoryContext),
    chatId,
  );
  const rowOldHistory = useMaybeEpicStore(
    (s) => rowOldHistoryOf(s, chatId),
    null,
  );
  const rowHasCommittedKind = useMaybeEpicStore(
    (s) => rowCommittedKindOf(s, chatId),
    false,
  );
  const optimisticCreate = useOptimisticCreateHistory(
    chatId,
    tabHostId,
    laneHostId,
    rowHasCommittedKind,
  );
  return selectResolvedChatHistoryFact({
    liveHistory,
    cloudChat,
    rowOldHistory,
    optimisticCreate,
    hasCommittedKind: rowHasCommittedKind || cloudHasCommittedKind(cloudChat),
  });
}
