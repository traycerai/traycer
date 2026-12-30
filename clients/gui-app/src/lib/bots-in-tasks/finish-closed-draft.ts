import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  forgetSentText,
  handedOver,
  laterText,
  markHandedOver,
  sentBoxText,
  takeBackHandedOver,
} from "@/lib/bots-in-tasks/sent-draft-box";
import {
  endHandOverTurn,
  inHandOverTurn,
} from "@/lib/bots-in-tasks/hand-over-turn";
import { containsFileAttachments } from "@/lib/composer/file-attachments";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { isWebApp } from "@/lib/mobile-app";
import { pendingPhoneDraftWrite } from "@/lib/persist/phone-draft-commits";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  addUnsentText,
  readComposerDraftSnapshot,
} from "@/stores/composer/composer-draft-store";
import { closeSentDraft } from "@/stores/epics/initial-chat-handoff-store";
import {
  awaitsHandOver,
  changeChatDraft,
  closeChatDraft,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

/**
 * What was typed after Send and is not in the new chat's box yet, or `null`
 * when that is nothing.
 */
export function textToHandOver(draft: ChatDraft): JsonContent | null {
  if (handedOver(draft.id) !== null) return null;
  return sentBoxText(draft.id) === null
    ? (draft.later ?? null)
    : laterText(draft.id);
}

/**
 * Puts what was typed after Send in the new chat's message box. Text with a
 * file, whose upload needs the draft's tab, and a box that cannot take it are
 * refused.
 */
export function handOverLaterText(
  draft: ChatDraft,
  chatId: string,
  later: JsonContent,
): boolean {
  const box = { epicId: draft.epicId, chatId };
  if (containsFileAttachments(later) || !addUnsentText(box, later, []))
    return false;
  const { draftId } = readComposerDraftSnapshot(box);
  markHandedOver(
    draft.id,
    later,
    draftId === null ? null : pendingPhoneDraftWrite(draftId),
  );
  return true;
}

/**
 * Lets go of the later text once the chat's box is saved with it. Until then
 * the draft keeps it: a sign-out drops a save that has not been made.
 */
async function settleHandOver(draft: ChatDraft): Promise<void> {
  const taken = handedOver(draft.id);
  if (taken !== null && taken.saving !== null && !(await taken.saving)) {
    takeBackHandedOver(draft.id);
    return;
  }
  const settled = [draft.later ?? null, taken?.text ?? null];
  forgetSentText(draft.id);
  // Text another window has saved since is still owed to the chat.
  await changeChatDraft(draft, (current) =>
    current.destination === draft.destination &&
    current.issue === null &&
    (current.later ?? null) !== null &&
    settled.some((text) => jsonValuesEqual(text, current.later))
      ? { ...current, later: null }
      : current,
  );
}

/**
 * Hands over what was typed after Send in a draft whose tab does not: it was
 * closed before it became its chat, or is another browser tab's. The draft
 * stays, so that reopening its tab still leads to the chat, and so does text
 * its chat's box could not take.
 */
export async function finishClosedDraft(draft: ChatDraft): Promise<void> {
  // A send that is still on its way ends the turn itself.
  if (!awaitsHandOver(draft)) return;
  try {
    await inHandOverTurn(draft.id, async () => {
      // The tab that had the turn before can have done it, or saved more.
      const current = isWebApp()
        ? await changeChatDraft(draft, (saved) => saved)
        : draft;
      if (
        current === undefined ||
        !awaitsHandOver(current) ||
        useAuthStore.getState().profile?.userId !== current.userId
      )
        return;
      // A fork's chat opens on its source's messages, not on this one alone.
      if (current.fork !== null) closeSentDraft(current.id);
      const later = textToHandOver(current);
      if (later === null || handOverLaterText(current, current.chatId, later))
        await settleHandOver(current);
    });
  } finally {
    endHandOverTurn(draft.id);
  }
}

/**
 * {@link finishClosedDraft} for a sent draft that needs no tab any more.
 * Answers whether it still owes something, and so stays.
 */
export async function finishSentDraft(draft: ChatDraft): Promise<boolean> {
  await finishClosedDraft(draft);
  return (await closeChatDraft(draft.userId, draft.id)) !== undefined;
}
