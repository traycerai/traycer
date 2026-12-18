import { createContext, use, useCallback, useSyncExternalStore } from "react";
import type { ChatRoleFact } from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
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
  readonly restartRead?: (() => void) | undefined;
}

/** Cloud copy metadata provided by `ChatTileSessionView` for published copies. */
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

function readHistoryValue(state: ChatSessionState): ChatHistoryFact | null {
  return state.history?.value ?? null;
}

function readEffectiveChatRoleKind(
  state: ChatSessionState,
): ChatRoleFact["kind"] {
  return effectiveChatRole(state).kind;
}

function useLiveSessionValue<T>(
  chatId: string,
  epicId: string | null,
  hostId: string | null,
  select: (state: ChatSessionState) => T,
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
    return handle === null ? null : select(handle.store.getState());
  });
}

function useLiveSessionHistoryFact(
  chatId: string,
  epicId: string | null,
  hostId: string | null,
): ChatHistoryFact | null {
  return useLiveSessionValue(chatId, epicId, hostId, readHistoryValue);
}

/**
 * The current connection generation's effective chat role kind for `chatId`
 * from its bound or registered live session, or `null` when none exists.
 */
export function useLiveSessionChatRole(
  chatId: string,
  epicId: string | null,
  hostId: string | null,
): ChatRoleFact["kind"] | null {
  return useLiveSessionValue(chatId, epicId, hostId, readEffectiveChatRoleKind);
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
  const rowHostId = useMaybeEpicStore((s) => rowHostIdOf(s, chatId), null);
  const liveHistory = useLiveSessionHistoryFact(
    chatId,
    epicId,
    tabHostId ?? rowHostId ?? laneHostId,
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
