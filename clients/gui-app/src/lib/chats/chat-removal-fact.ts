import type { ChatRecordRemovalReason } from "@traycer/protocol/host/epic/chat-records";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { EMPTY_CHATS_SLICE } from "@/stores/epics/open-epic/types";

/**
 * Why a chat is gone: a stream retraction, a delete this app made and its
 * host confirmed, or absence from a list that covers the chat.
 */
export type ChatRemovalFact = ChatRecordRemovalReason | "ownDelete" | "absent";

/** The session's facts about removed chats, as its store holds them. */
export type ChatRemovalFacts = Pick<
  OpenEpicState,
  | "chatListCoverage"
  | "chats"
  | "chatRetractions"
  | "absentIds"
  | "confirmedChatDeletions"
>;

export type ChatRemovalState = ChatRemovalFacts &
  Pick<OpenEpicState, "chatRecordListAuthoritative">;

/** A chat as its reader knows it. An owner or host it does not know is `null`. */
export interface ChatRemovalSubject {
  readonly chatId: string;
  readonly ownerUserId: string | null;
  readonly hostId: string | null;
}

/** For `useShallow`: every field is the store's own reference. */
export function selectChatRemovalFacts(state: OpenEpicState): ChatRemovalFacts {
  return {
    chatListCoverage: state.chatListCoverage,
    chats: state.chats,
    chatRetractions: state.chatRetractions,
    absentIds: state.absentIds,
    confirmedChatDeletions: state.confirmedChatDeletions,
  };
}

/** What a reader with no open session holds: nothing that removes a chat. */
export const NO_CHAT_REMOVAL_FACTS: ChatRemovalFacts = Object.freeze({
  chatListCoverage: "whole",
  chats: EMPTY_CHATS_SLICE,
  chatRetractions: Object.freeze({}),
  absentIds: new Set<string>(),
  confirmedChatDeletions: Object.freeze([]),
});

export function chatRemovalSubjectOfTile(
  ref: EpicCanvasTileRef,
): ChatRemovalSubject {
  return {
    chatId: ref.id,
    ownerUserId: ref.type === "chat" ? (ref.ownerUserId ?? null) : null,
    hostId: ref.hostId,
  };
}

/**
 * The one decision that a chat is gone. Every tab close, payload drop and
 * deleted body for a chat asks this.
 *
 * Under `whole` coverage the answered list holds every chat, so a chat it
 * does not hold is gone. A fact counts only once the record list, and the
 * cloud chat list when the reader consults one (`cloudListAnswered`; `true`
 * for a reader that consults none), have answered, and only while the chat
 * is not held.
 *
 * Under `unarchived` coverage a missing chat may only be archived. It is gone
 * on a fact alone, in this order: a retraction, an own confirmed delete, an
 * `absent` answer to a read by id. A chat with none is unknown, never gone.
 */
export function chatRemovalFact(
  state: ChatRemovalState,
  subject: ChatRemovalSubject,
  cloudListAnswered: boolean,
): ChatRemovalFact | null {
  if (state.chatListCoverage === "unarchived") {
    return (
      removalOf(state, subject) ??
      (state.absentIds.has(subject.chatId) ? "absent" : null)
    );
  }
  if (!state.chatRecordListAuthoritative || !cloudListAnswered) return null;
  if (Object.hasOwn(state.chats.byId, subject.chatId)) return null;
  return removalOf(state, subject) ?? "absent";
}

function removalOf(
  state: ChatRemovalFacts,
  subject: ChatRemovalSubject,
): ChatRecordRemovalReason | "ownDelete" | null {
  const { chatId, ownerUserId, hostId } = subject;
  if (Object.hasOwn(state.chatRetractions, chatId)) {
    return state.chatRetractions[chatId];
  }
  const ownDelete = state.confirmedChatDeletions.some(
    (deletion) =>
      deletion.chatId === chatId &&
      (ownerUserId === null || deletion.ownerUserId === ownerUserId) &&
      (hostId === null || deletion.originHostId === hostId),
  );
  return ownDelete ? "ownDelete" : null;
}
