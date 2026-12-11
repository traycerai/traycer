import type { JsonContent } from "@traycer/protocol/common/registry";

import { mentionAttrsFromAttachment } from "@/lib/composer/tiptap-json-content";
import type { MentionAttachment } from "@/lib/composer/types";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  createEmptyNewConversationContent,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";

import { appendBlocks } from "./append-quote-to-draft";

/**
 * A paragraph holding one mention chip - the same node the `@`-picker and a
 * drop insert - followed by a space, so typing continues after the chip.
 */
function mentionParagraph(mention: MentionAttachment): JsonContent {
  return {
    type: "paragraph",
    content: [
      { type: "mention", attrs: mentionAttrsFromAttachment(mention) },
      { type: "text", text: " " },
    ],
  };
}

/**
 * Appends a mention to a chat's composer draft. Never replaces the draft and
 * never sends: the user writes the message around it. See
 * `appendTerminalQuoteToDraft` for why the store bump is enough to land the
 * caret after the chip.
 */
export function appendMentionToDraft(
  address: ChatDraftAddress,
  mention: MentionAttachment,
): void {
  const draft = readComposerDraftSnapshot(address);
  const next = appendBlocks(draft.content, [mentionParagraph(mention)]);
  useComposerDraftStore.getState().replaceDraft(address, next, null);
}

/**
 * The same chip, appended to the new-conversation modal's per-epic draft - the
 * path for a chat that does not exist yet. Must be written BEFORE the open
 * request or the composer opens empty.
 */
export function appendMentionToNewConversationDraft(
  epicId: string,
  mention: MentionAttachment,
): void {
  const store = useNewConversationModalStore.getState();
  const current =
    store.draftPatchesByEpicId[epicId]?.content ??
    createEmptyNewConversationContent();
  store.setContent(epicId, appendBlocks(current, [mentionParagraph(mention)]));
  store.clearSelection(epicId);
}
