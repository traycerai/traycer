import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

/**
 * Puts a comment in a box as a read of the saved record does: no edit, so the
 * revision stays. Set directly, since only a desktop read adds to a held draft.
 */
export function readInComment(
  address: ChatDraftAddress,
  comment: BrowserAnnotationRecord,
): void {
  const key = chatDraftKey(address);
  useComposerDraftStore.setState(({ drafts }) => {
    const draft = drafts[key];
    if (draft === undefined) throw new Error("expected a draft in the box");
    return {
      drafts: {
        ...drafts,
        [key]: { ...draft, browserAnnotations: [comment] },
      },
    };
  });
}
