import { createContext, useCallback, useMemo, useState } from "react";
import { createStore, useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  sessionDrawsOpening,
  type OpeningChat,
} from "@/components/epic-canvas/renderers/chat-tile-opening";
import {
  chatTileCanAct,
  composerTurn,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { stopChatTurn } from "@/hooks/chats/use-chat-actions";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useInitialChatLanded } from "@/lib/epics/landed-initial-chats";
import { useChatPrewarmSessionHandle } from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  effectiveChatAccessVerdict,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { ownerControlAnswer } from "@/stores/chats/subscriber-may-act";
import {
  selectOpeningHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

/**
 * The session of the chat an opening draws, from the moment its create
 * answered; the live chat joins the same one. `null` before that, and where
 * nothing opens it before the live chat does.
 */
export const OpeningSessionContext =
  createContext<ChatSessionStoreHandle | null>(null);

/** The state a hook reads while there is no session. */
const NO_SESSION = createStore<ChatSessionState | null>(() => null);

export function useOpeningSessionState<T>(
  session: ChatSessionStoreHandle | null,
  select: (state: ChatSessionState | null) => T,
): T {
  return useStore(session?.store ?? NO_SESSION, select);
}

/**
 * Joins the session of the chat an opening draws, from its create's answer on;
 * `chat` is `null` while no opening is drawn.
 */
export function useOpeningSession(
  chat: OpeningChat | null,
): ChatSessionStoreHandle | null {
  const hostId = chat?.hostId ?? "";
  const epicId = chat?.epicId ?? "";
  const chatId = chat?.chatId ?? "";
  const landed = useInitialChatLanded(hostId, epicId, chatId);
  // The live chat retires the mark once the task lists the chat, which the
  // opening can outlive.
  const [landedChatId, setLandedChatId] = useState<string | null>(null);
  if (landed && landedChatId !== chatId) setLandedChatId(chatId);
  const listens = chat !== null && landedChatId === chatId;
  return useChatPrewarmSessionHandle(epicId, chatId, hostId, listens);
}

/**
 * Whether an opening has nothing left to stand in for: its first message is no
 * longer on its way, and the chat's session does not hold it. The live chat
 * settles a message the chat has, and sends one it lacks, before its list
 * shows either, so the opening draws the message on until the list does.
 */
export function useOpeningEnded(
  chat: OpeningChat,
  session: ChatSessionStoreHandle | null,
): boolean {
  const { sending, sentId } = useInitialChatHandoffStore(
    useShallow((state) => {
      const sent = selectOpeningHandoff(state, chat);
      return { sending: sent !== null, sentId: sent?.messageId ?? null };
    }),
  );
  const [messageId, setMessageId] = useState(sentId);
  if (sentId !== null && sentId !== messageId) setMessageId(sentId);
  const held = useOpeningSessionState(
    session,
    (state) =>
      state !== null &&
      state.fatalClose === null &&
      [state.messages, state.pendingUserMessages].some((messages) =>
        messages.some((message) => message.messageId === messageId),
      ),
  );
  return !sending && !held;
}

/** The message box's turn while an opening is drawn. */
export interface OpeningTurn {
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly stopDisabled: boolean;
  readonly onStopTurn: (() => void) | null;
}

/** The first message is on its way, with nothing yet that could be stopped. */
const SENDING = {
  status: "running",
  stopDisabled: false,
  stopInert: true,
} as const;

/**
 * The box's turn from the chat's session, by the live chat's own rule: a reply
 * the opening draws can be stopped from the box under it.
 */
export function useOpeningTurn(
  session: ChatSessionStoreHandle | null,
  awaitingDispatch: boolean,
): OpeningTurn {
  const signedIn = useAuthStore((state) => state.profile !== null);
  // A phone asks before it stops, and only the live chat can ask.
  const asksFirst = useIsMobileViewport();
  const ownHost = session?.servingHostId !== POOL_HOST_ID;
  const turn = useOpeningSessionState(
    session,
    useShallow((state) =>
      state === null
        ? SENDING
        : composerTurn(
            state,
            sessionDrawsOpening(state, awaitingDispatch),
            chatTileCanAct(
              state.connectionStatus,
              ownHost &&
                ownerControlAnswer(
                  effectiveChatAccessVerdict(state),
                  state.subscriberMayAct,
                ) === true,
              signedIn,
            ),
          ),
    ),
  );
  const stop = useCallback(() => {
    if (session !== null) stopChatTurn(session.store);
  }, [session]);
  const { status, stopDisabled, stopInert } = turn;
  return useMemo(
    () => ({
      activeTurnStatus: status,
      stopDisabled,
      onStopTurn: stopInert || asksFirst ? null : stop,
    }),
    [asksFirst, status, stop, stopDisabled, stopInert],
  );
}
