import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import { parseMirroredDraftRow } from "@traycer-clients/shared/landing-send-operations";
import { authoredDesktopDraft } from "../draft-take-source";
import {
  composerDraftTakeSource,
  useComposerDraftStore,
  readComposerDraftSnapshot,
} from "@/stores/composer/composer-draft-store";

export * from "@/stores/composer/composer-draft-store";

// Some delivery fixtures stage an existing record and its separate
// authorship independently, including replay from an older window.
// For an editor input use setAuthoredComposerSnapshot directly.
export function recordComposerAuthoredEdit(address: ChatDraftAddress): void {
  const source = composerDraftTakeSource(address);
  if (source === undefined) return;
  const key = chatDraftKey(address);
  const draft = readComposerDraftSnapshot(address);
  const row = parseMirroredDraftRow(source.row);
  if (row === null) throw new Error("Expected a serialized composer draft");
  const draftEditId = authoredDesktopDraft(source.address, draft.draftId, row);
  if (draftEditId !== null)
    useComposerDraftStore.setState((state) => ({
      drafts: {
        ...state.drafts,
        [key]: { ...draft, draftEditId },
      },
    }));
}
