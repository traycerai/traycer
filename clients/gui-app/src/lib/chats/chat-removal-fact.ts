import type { ChatRecordRemovalReason } from "@traycer/protocol/host/epic/chat-records";
import { agreedChatRetraction } from "@/stores/epics/open-epic/chat-retraction";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * Why a chat is gone: a stream retraction, a delete this app made and its
 * host confirmed, or absence from a list that covers the chat.
 */
export type ChatRemovalFact = ChatRecordRemovalReason | "ownDelete" | "absent";

/** The session's facts about removed chats, as its store holds them. */
export interface ChatRemovalFacts extends Pick<
  OpenEpicState,
  | "chatListCoverage"
  | "chatRetractions"
  | "absentIds"
  | "confirmedChatDeletions"
> {
  /**
   * The ids of the chats the session holds: `chats.allIds`, whose reference
   * holds across a row's edits, so a reader is not re-run by a rename.
   */
  readonly heldChatIds: readonly string[];
}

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
    heldChatIds: state.chats.allIds,
    chatRetractions: state.chatRetractions,
    absentIds: state.absentIds,
    confirmedChatDeletions: state.confirmedChatDeletions,
  };
}

/** The removal state of a session read once, outside React. */
export function chatRemovalStateOf(state: OpenEpicState): ChatRemovalState {
  return {
    ...selectChatRemovalFacts(state),
    chatRecordListAuthoritative: state.chatRecordListAuthoritative,
  };
}

/** What a reader with no open session holds: nothing that removes a chat. */
export const NO_CHAT_REMOVAL_FACTS: ChatRemovalFacts = Object.freeze({
  chatListCoverage: "whole",
  heldChatIds: Object.freeze([]),
  chatRetractions: Object.freeze({}),
  absentIds: new Set<string>(),
  confirmedChatDeletions: Object.freeze([]),
});

/**
 * The chat a tile instance stands for, as `chatRemovalFact` matches it. An
 * untagged tile takes the owner its own confirmed open by address names
 * (`confirmedOwnerUserId`); an expectation the instance was not confirmed
 * under is no proof of identity.
 */
export function chatRemovalSubjectOfTile(
  ref: EpicCanvasTileRef,
  confirmedOwnerUserId: string | null,
): ChatRemovalSubject {
  return {
    chatId: ref.id,
    ownerUserId:
      ref.type === "chat" ? (ref.ownerUserId ?? confirmedOwnerUserId) : null,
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
  /**
   * Whether the viewer's session is verified for the cloud. Absence from a
   * read by id counts only in a verified session; under `whole` coverage each
   * reader's `answered` keeps its own rule, as before.
   */
  readonly authorized: boolean;
}

/** For a reader that consults no cloud chat list. */
export const NO_CLOUD_EVIDENCE: ChatCloudEvidence = Object.freeze({
  answered: true,
  known: false,
  authorized: true,
});

/**
 * Whether `fact` removes the chat whatever else a reader holds under its id,
 * whichever host its tile is bound to, and while its create is still marked
 * pending. Only an own confirmed delete does: it matches the chat's owner and
 * host exactly. A retraction is matched with what the reader knows of the
 * chat, which may leave its owner or host open, so it removes only a chat no
 * exemption keeps.
 */
export function removalOutranksPresence(fact: ChatRemovalFact | null): boolean {
  return fact === "ownDelete";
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
 * does: once the cloud list has answered in a verified session, and not while
 * a cloud row keeps the chat live. A chat with none of these is unknown, never
 * gone.
 */
export function chatRemovalFact(
  state: ChatRemovalState,
  subject: ChatRemovalSubject,
  cloud: ChatCloudEvidence,
): ChatRemovalFact | null {
  if (state.chatListCoverage === "unarchived") {
    const removal = removalOf(state, subject);
    if (removal !== null) return removal;
  }
  return chatAbsenceFact(state, subject.chatId, cloud);
}

/**
 * Whether no chat of `chatId` is visible to this reader, whatever else it
 * holds for that id: the `absent` that `chatRemovalFact` answers when no
 * retraction or own delete comes first. For a reader that knows only a bare
 * id, which a retraction or an own delete cannot be pinned to.
 */
export function chatAbsenceFact(
  state: ChatRemovalState,
  chatId: string,
  cloud: ChatCloudEvidence,
): "absent" | null {
  if (state.chatListCoverage === "unarchived") {
    return state.absentIds.has(chatId) &&
      cloud.answered &&
      cloud.authorized &&
      !cloud.known
      ? "absent"
      : null;
  }
  if (!state.chatRecordListAuthoritative || !cloud.answered || cloud.known) {
    return null;
  }
  return holds(state.heldChatIds, chatId) ? null : "absent";
}

const heldChatIdSets = new WeakMap<readonly string[], ReadonlySet<string>>();

/** Membership in `heldChatIds`, built once per held list. */
function holds(heldChatIds: readonly string[], chatId: string): boolean {
  let held = heldChatIdSets.get(heldChatIds);
  if (held === undefined) {
    held = new Set(heldChatIds);
    heldChatIdSets.set(heldChatIds, held);
  }
  return held.has(chatId);
}

/**
 * An own delete names one identity, so for that identity it wins over a
 * retraction of the same id. An owner or host the reader does not know
 * matches no own delete.
 */
function removalOf(
  state: ChatRemovalFacts,
  subject: ChatRemovalSubject,
): ChatRecordRemovalReason | "ownDelete" | null {
  const { chatId, ownerUserId, hostId } = subject;
  const ownDelete =
    ownerUserId !== null &&
    hostId !== null &&
    state.confirmedChatDeletions.some(
      (deletion) =>
        deletion.chatId === chatId &&
        deletion.ownerUserId === ownerUserId &&
        deletion.originHostId === hostId,
    );
  if (ownDelete) return "ownDelete";
  return agreedChatRetraction(state.chatRetractions, subject);
}
