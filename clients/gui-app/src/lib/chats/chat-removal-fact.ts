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

/** What a reader knows of the task's cloud chat list for one chat. */
export interface ChatCloudEvidence {
  /** Whether the list has answered, so a chat missing from it is missing. */
  readonly answered: boolean;
  /**
   * Whether a row of it keeps this chat's tile live. A chat can be bound to
   * this host and have no record here, a leased identity that never adopted
   * its rows, and still be a chat: the host-side list already leaves out what
   * this host's registry deleted.
   */
  readonly known: boolean;
}

/** For a reader that consults no cloud chat list. */
export const NO_CLOUD_EVIDENCE: ChatCloudEvidence = Object.freeze({
  answered: true,
  known: false,
});

/**
 * Whether `fact` removes the chat whatever else a reader holds under its id,
 * and whichever host its tile is bound to. Only `unarchived` coverage answers
 * a deleted retraction or an own confirmed delete; a revoked chat keeps its
 * no-longer-shared banner.
 */
export function removalOutranksPresence(fact: ChatRemovalFact | null): boolean {
  return fact === "deleted" || fact === "ownDelete";
}

/**
 * The one decision that a chat is gone. Every tab close, payload drop and
 * deleted body for a chat asks this.
 *
 * Under `whole` coverage the answered list holds every chat, so a chat it
 * does not hold is `absent`. That counts only once the record list and the
 * reader's cloud chat list have answered, and not while a cloud row keeps the
 * chat live.
 *
 * Under `unarchived` coverage a missing chat may only be archived. A
 * retraction or an own confirmed delete removes it whatever either list says.
 * An `absent` answer to a read by id counts as absence from the whole list
 * does: once the cloud list has answered, and not while a cloud row keeps the
 * chat live. A chat with none of these is unknown, never gone.
 */
export function chatRemovalFact(
  state: ChatRemovalState,
  subject: ChatRemovalSubject,
  cloud: ChatCloudEvidence,
): ChatRemovalFact | null {
  if (state.chatListCoverage === "unarchived") {
    const removal = removalOf(state, subject);
    if (removal !== null) return removal;
    return state.absentIds.has(subject.chatId) && cloud.answered && !cloud.known
      ? "absent"
      : null;
  }
  if (!state.chatRecordListAuthoritative || !cloud.answered || cloud.known) {
    return null;
  }
  return Object.hasOwn(state.chats.byId, subject.chatId) ? null : "absent";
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
