import { use, useCallback, useSyncExternalStore } from "react";
import { AsksAccessContext } from "@/components/chat/asks-access-context";
import { courierPeerNameIn } from "@/components/courier/courier-peer-name";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import { ComposerCallContext } from "@/components/layout/voice/composer-call-context";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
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
 * Only a writable conversation on a spoken-message connection can take a call.
 * While the chat's host still asks for access it is offered as well: a press
 * waits for the answer (`HeldPresses`).
 */
export function useCallAvailability(
  target: CallTarget,
): "ready" | "pending" | "hidden" {
  const { epicId, chatId, hostId } = target;
  const conversation = useIsCourierChat(chatId);
  const asksAccess = use(AsksAccessContext);
  const session = useExistingChatSessionHandle(epicId, chatId, hostId);
  const subscribe = useCallback(
    (listener: () => void) =>
      session === null ? () => undefined : session.store.subscribe(listener),
    [session],
  );
  return useSyncExternalStore(subscribe, () => {
    const state = session?.store.getState();
    if (state === undefined) return "pending";
    const canAct = state.access?.canAct;
    const spoken = state.takesSpokenMessages();
    if (conversation && spoken && (asksAccess || canAct === true))
      return "ready";
    if (
      canAct === false ||
      state.chatRole.kind === "agent" ||
      state.accessVerdict.kind === "refused" ||
      state.fatalClose !== null ||
      (state.connectionStatus === "open" && !spoken)
    )
      return "hidden";
    return !state.snapshotLoaded || state.chatRole.kind === "pending"
      ? "pending"
      : "hidden";
  });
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
