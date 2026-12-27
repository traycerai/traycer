import { copyPendingFileUploads } from "@/lib/composer/file-attachments";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  readComposerDraftSnapshot,
  restoreComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

/**
 * Prefill the clone after "Choose another host". Only an explicit
 * Send or Delete may retire the original draft.
 */
export function carryComposerDraft(
  from: ChatDraftAddress,
  to: ChatDraftAddress,
): void {
  const draft = readComposerDraftSnapshot(from);
  if (
    !contentIsSubmittable(draft.content) &&
    draft.browserAnnotations.length === 0
  )
    return;
  // Main can already have a sibling window's edit while this window
  // still sees an empty slot. A restore lets main refuse that stale copy.
  restoreComposerDraft(
    to,
    () => {
      const target = readComposerDraftSnapshot(to);
      if (
        target.revision !== 0 ||
        target.draftId !== null ||
        target.browserAnnotations.length !== 0
      )
        return false;
      const store = useComposerDraftStore.getState();
      store.restoreBrowserAnnotations(to, draft.browserAnnotations);
      store.replaceDraft(
        to,
        copyPendingFileUploads(draft.content),
        draft.selection,
      );
      return true;
    },
    null,
  );
}
