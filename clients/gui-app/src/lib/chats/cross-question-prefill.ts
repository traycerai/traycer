import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

/**
 * The question Cross Question put in a new thread's message box, by the
 * box's address, as the text it reads as. Kept for this window's life: what
 * it guards is a box this window filled.
 */
const seeded = new Map<string, string>();

function quoteText(node: JsonContent): string {
  return extractPlainTextFromComposerJSONContent({
    type: "doc",
    content: [node],
  });
}

/**
 * Fills the message box of the thread `address` names, which this window is
 * creating and no one has written in yet, with `quote` and an empty line
 * under it for the person's question.
 */
export function seedCrossQuestionDraft(
  address: ChatDraftAddress,
  quote: JsonContent,
): void {
  seeded.set(chatDraftKey(address), quoteText(quote));
  useComposerDraftStore
    .getState()
    .replaceDraft(
      address,
      { type: "doc", content: [quote, { type: "paragraph" }] },
      null,
    );
}

/**
 * Whether `content`, the box at `address`, holds nothing of the person's own
 * beside the question Cross Question put there: such a box is not sent.
 * Once the person types, attaches or edits the quote, it is theirs to send.
 */
export function holdsOnlyCrossQuestion(
  address: ChatDraftAddress,
  content: JsonContent,
): boolean {
  const quote = seeded.get(chatDraftKey(address));
  if (quote === undefined) return false;
  const nodes = content.content ?? [];
  const at = nodes.findIndex(
    (node) => node.type === "blockquote" && quoteText(node) === quote,
  );
  if (at < 0) return false;
  return !contentIsSubmittable({
    ...content,
    content: nodes.filter((_, index) => index !== at),
  });
}

/**
 * The thread was not made: empties its box when it still holds only the
 * question, so nothing is left behind for a chat that does not exist.
 */
export function withdrawCrossQuestionDraft(address: ChatDraftAddress): void {
  const key = chatDraftKey(address);
  if (!seeded.has(key)) return;
  if (
    holdsOnlyCrossQuestion(address, readComposerDraftSnapshot(address).content)
  ) {
    useComposerDraftStore.getState().clearDraft(address);
  }
  seeded.delete(key);
}
