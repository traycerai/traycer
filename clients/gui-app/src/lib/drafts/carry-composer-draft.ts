import { contentIsSubmittable } from "@/lib/composer/composer-content";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  readComposerDraftSnapshot,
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
  const store = useComposerDraftStore.getState();
  // The cards go first: the text's write announces the row as it stands.
  store.restoreBrowserAnnotations(to, draft.browserAnnotations);
  store.replaceDraft(to, draft.content, draft.selection);
}
