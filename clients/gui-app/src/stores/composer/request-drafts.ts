import { create } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";

/** What the person has chosen for one field, before it is sent. */
export interface FieldDraft {
  readonly optionIds: ReadonlyArray<string>;
  /** The typed answer as it is sent: the plain text of `content` once edited. */
  readonly text: string;
  /**
   * The typed answer as the editor holds it, mention chips included; `null`
   * until the person edits it.
   */
  readonly content: JsonContent | null;
  readonly otherSelected: boolean;
}

/** A request's choices in this window, by field id, and whether they went out. */
export interface RequestDraft {
  /** Where this answer is being written, until the request settles. */
  readonly address?: ChatDraftAddress | null;
  readonly page: number;
  readonly highlight: string | null;
  readonly fields: Readonly<Record<string, FieldDraft>>;
  readonly sent: "send" | "skip" | null;
  /** A permission's reason for a Deny, and whether its field is open. */
  readonly denial: { readonly open: boolean; readonly note: string };
}

const UNTOUCHED: RequestDraft = {
  page: 0,
  highlight: null,
  fields: {},
  sent: null,
  denial: { open: false, note: "" },
};

/**
 * Choices by request id. Outside the card because the windowed transcript
 * unmounts a row scrolled far away; a draft is the person's work. A request
 * with no entry here has not been touched. A card that unmounts once its
 * request is no longer open drops the entry.
 */
export const useRequestDraftStore = create<{
  readonly drafts: Readonly<Record<string, RequestDraft>>;
}>()(() => ({ drafts: {} }));

export function readRequestDraft(requestId: string): RequestDraft | null {
  const { drafts } = useRequestDraftStore.getState();
  return Object.hasOwn(drafts, requestId) ? drafts[requestId] : null;
}

export function dropRequestDraft(requestId: string): void {
  useRequestDraftStore.setState((state) => {
    if (!Object.hasOwn(state.drafts, requestId)) return state;
    return {
      drafts: Object.fromEntries(
        Object.entries(state.drafts).filter(([id]) => id !== requestId),
      ),
    };
  });
}

/** An `update` that returns the draft it was given writes nothing. */
export function updateRequestDraft(
  requestId: string,
  update: (current: RequestDraft) => RequestDraft,
): void {
  useRequestDraftStore.setState((state) => {
    const current = Object.hasOwn(state.drafts, requestId)
      ? state.drafts[requestId]
      : UNTOUCHED;
    const next = update(current);
    return next === current
      ? state
      : { drafts: { ...state.drafts, [requestId]: next } };
  });
}

export function hasUnsentRequestAnswer(address: ChatDraftAddress): boolean {
  return Object.values(useRequestDraftStore.getState().drafts).some(
    (draft) =>
      draft.sent === null &&
      draft.address?.epicId === address.epicId &&
      draft.address.chatId === address.chatId &&
      Object.values(draft.fields).some(
        (field) => field.optionIds.length || field.text.trim(),
      ),
  );
}
