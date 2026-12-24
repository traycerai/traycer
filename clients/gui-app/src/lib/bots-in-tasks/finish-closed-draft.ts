import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  forgetSentText,
  handedOverText,
  laterText,
  markHandedOver,
  sentBoxText,
} from "@/lib/bots-in-tasks/sent-draft-box";
import { containsFileAttachments } from "@/lib/composer/file-attachments";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { useAuthStore } from "@/stores/auth/auth-store";
import { retainUnsentOpening } from "@/stores/composer/composer-draft-store";
import { closeSentDraft } from "@/stores/epics/initial-chat-handoff-store";
import {
  awaitsHandOver,
  changeChatDraft,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

/**
 * What was typed after Send and is not in the new chat's box yet, or `null`
 * when that is nothing.
 */
export function textToHandOver(draft: ChatDraft): JsonContent | null {
  if (handedOverText(draft.id) !== null) return null;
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
  if (
    containsFileAttachments(later) ||
    !retainUnsentOpening({ epicId: draft.epicId, chatId }, later, [])
  )
    return false;
  markHandedOver(draft.id, later);
  return true;
}

/**
 * Hands over what was typed after Send in a draft whose tab was closed before
 * it became its chat. The draft stays, so that reopening its tab still leads to
 * the chat, and so does text its chat's box could not take.
 */
export async function finishClosedDraft(draft: ChatDraft): Promise<void> {
  if (
    !awaitsHandOver(draft) ||
    useAuthStore.getState().profile?.userId !== draft.userId
  )
    return;
  // A fork's chat opens on its source's messages, not on this one alone.
  if (draft.fork !== null) closeSentDraft(draft.id);
  const later = textToHandOver(draft);
  if (later !== null && !handOverLaterText(draft, draft.chatId, later)) return;
  const settled = [draft.later ?? null, handedOverText(draft.id)];
  forgetSentText(draft.id);
  // Text another window has saved since is still owed to the chat.
  await changeChatDraft(draft, (current) =>
    awaitsHandOver(current) &&
    (current.later ?? null) !== null &&
    settled.some((text) => jsonValuesEqual(text, current.later))
      ? { ...current, later: null }
      : current,
  );
}
