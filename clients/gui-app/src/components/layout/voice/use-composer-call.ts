import { use, useCallback, useSyncExternalStore } from "react";
import { AsksAccessContext } from "@/components/chat/asks-access-context";
import { courierPeerNameIn } from "@/components/courier/courier-peer-name";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import {
  ComposerCallContext,
  LandingComposerCallContext,
  OpeningBotBoxContext,
} from "@/components/layout/voice/composer-call-context";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { useNamedChat } from "@/hooks/chats/use-hold-task-chats";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useDraftTaskReservation } from "@/stores/home/pending-task";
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
  const opening = use(OpeningBotBoxContext);
  const landing = use(LandingComposerCallContext);
  const candidate = target ?? (opening === "draft" ? null : opening);
  const draftId = useVoiceSessionStore((state) => state.landingDraftId);
  const reservation = useDraftTaskReservation(
    opening === null ? null : draftId,
  );
  return useVoiceSessionStore(
    (state) =>
      ownsLastCall(state) &&
      ((candidate !== null && callPlacedFrom(state, candidate)) ||
        (candidate !== null &&
          draftId === state.landingDraftId &&
          candidate.epicId === reservation?.epicId &&
          candidate.chatId === reservation.chatId &&
          candidate.hostId === reservation.hostId) ||
        (landing !== null && landing.draftId === state.landingDraftId)) &&
      (state.phase !== "idle" ||
        (!recording &&
          !focusRow &&
          (state.endReason !== null || state.refusal !== null))),
  );
}

function callPlacedFrom(state: VoiceSessionState, target: CallTarget): boolean {
  const placed = state.placedFrom;
  return (
    placed !== null &&
    placed.epicId === target.epicId &&
    placed.chatId === target.chatId &&
    placed.hostId === target.hostId
  );
}

/**
 * Only a writable conversation on a spoken-message connection can take a call.
 * While the chat's host still asks for access it is offered as well: a press
 * waits for the answer (`HeldPresses`). A chat that could take one stays
 * `reconnecting` while its connection is down.
 */
export function useCallAvailability(
  target: CallTarget,
): "ready" | "reconnecting" | "pending" | "hidden" {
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
    const mayCall =
      conversation && (asksAccess || state.access?.canAct === true);
    if (mayCall && state.takesSpokenMessages()) return "ready";
    if (refusesCalls(state)) return "hidden";
    if (
      mayCall &&
      state.connectionStatus !== "closed" &&
      state.spokenSendProtocolSupported === true
    )
      return "reconnecting";
    return !state.snapshotLoaded || state.chatRole.kind === "pending"
      ? "pending"
      : "hidden";
  });
}

/** Whether this chat takes no call, also once its connection is back. */
function refusesCalls(state: ChatSessionState): boolean {
  return (
    state.access?.canAct === false ||
    state.chatRole.kind === "agent" ||
    state.accessVerdict.kind === "refused" ||
    state.fatalClose !== null ||
    (state.connectionStatus === "open" && !state.takesSpokenMessages())
  );
}

/** The bot a call in this chat is with: a thread's bot, not its title. */
export function useCalledBotName(chatId: string): string {
  useNamedChat(chatId, true);
  return useMaybeEpicStore(
    useCallback((task) => calledBotNameIn(task, chatId), [chatId]),
    courierPeerNameIn(null, chatId),
  );
}

function calledBotNameIn(task: OpenEpicState, chatId: string): string {
  const botId = threadParentId(chatRow(task.chats.byId, chatId));
  return courierPeerNameIn(task, botId ?? chatId);
}
