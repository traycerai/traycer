import { contentIsSubmittable } from "@/lib/composer/composer-content";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { submitCarriedComposerDraft } from "@/lib/drafts/draft-mirror-coordinator";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

/**
 * Moves a chat composer's unsent draft to the composer of the chat that
 * continues it - a clone on another host - and retires it here exactly as a
 * send would, so it neither stays behind nor lands in Drafts. Nothing is sent:
 * the clone's composer shows it, and that composer's own Send judges it. A
 * composer with nothing to send moves nothing.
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
  store.replaceDraft(to, draft.content, draft.selection);
  store.restoreBrowserAnnotations(to, draft.browserAnnotations);
  void submitCarriedComposerDraft(from, to);
}
