import { use, useCallback, useSyncExternalStore } from "react";
import { CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { courierPeerNameIn } from "@/components/courier/courier-peer-name";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import { ComposerCallContext } from "@/components/layout/voice/composer-call-context";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { useNegotiatedStreamMethodVersion } from "@/hooks/host/use-host-supports-method";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  ownsLastCall,
  useVoiceSessionStore,
  type CallTarget,
  type VoiceSessionState,
} from "@/stores/voice/voice-session-store";

/**
 * Whether this message box draws the call in place of its toolbar row: while
 * the call placed from it runs, and then until the line about how it went is
 * dismissed. That line never takes the place of a recording's controls, or of
 * those on the one row a phone draws the box on.
 */
export function useComposerCallShown(
  recording: boolean,
  focusRow: boolean,
): boolean {
  const target = use(ComposerCallContext);
  return useVoiceSessionStore(
    (state) =>
      target !== null &&
      callPlacedFrom(state, target) &&
      (state.phase !== "idle" ||
        (!recording &&
          !focusRow &&
          (state.endReason !== null || state.refusal !== null))),
  );
}

/**
 * Whether the call running now, or the last one's line, was placed from
 * `target` under the sign-in now current.
 */
function callPlacedFrom(state: VoiceSessionState, target: CallTarget): boolean {
  const placed = state.placedFrom;
  return (
    ownsLastCall(state) &&
    placed !== null &&
    placed.epicId === target.epicId &&
    placed.chatId === target.chatId &&
    placed.hostId === target.hostId
  );
}

/**
 * Whether `target` can be called now: this deployment offers voice, the chat
 * is a bot's or a thread's, its computer takes messages marked spoken, and the
 * person can write in it on an open connection.
 */
export function useCallOffered(target: CallTarget): boolean {
  const { epicId, chatId, hostId } = target;
  const voiceOffered = useVoiceSessionStore(
    (state) => state.availability === "live" && state.driver !== null,
  );
  const conversation = useIsCourierChat(chatId);
  const chatLine = useNegotiatedStreamMethodVersion(hostId, "chat.subscribe");
  const takesSpoken =
    chatLine?.major === 1 && chatLine.minor >= CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR;
  const session = useExistingChatSessionHandle(epicId, chatId, hostId);
  const subscribe = useCallback(
    (listener: () => void) =>
      session === null ? () => undefined : session.store.subscribe(listener),
    [session],
  );
  const canWrite = useSyncExternalStore(subscribe, () => {
    const state = session?.store.getState();
    return state?.connectionStatus === "open" && state.access?.canAct === true;
  });
  return voiceOffered && conversation && takesSpoken && canWrite;
}

/** The bot a call in this chat is with: a thread's bot, not its title. */
export function useCalledBotName(chatId: string): string {
  return useMaybeEpicStore(
    useCallback((task) => calledBotNameIn(task, chatId), [chatId]),
    courierPeerNameIn(null, chatId),
  );
}

function calledBotNameIn(task: OpenEpicState, chatId: string): string {
  const botId = threadParentId(chatRow(task.chats.byId, chatId));
  return courierPeerNameIn(task, botId ?? chatId);
}
