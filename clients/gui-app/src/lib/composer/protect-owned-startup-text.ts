import {
  dropStartupKeys,
  dropStartupKeysFor,
  protectStartupKeys,
  type StartupChatTile,
} from "./startup-keys";
import { insertStartupText } from "./startup-text";
import { onWindowGoing } from "@/lib/windows/window-going";
import { desktopLandingSends } from "@/lib/persist/landing-sends-port";
import {
  appliedClearCount,
  currentDesktopClearRevision,
  preferenceStorage,
  subscribeDraftsClear,
} from "@/lib/persist/preference-storage";
import {
  readComposerDraftSnapshot,
  recordComposerAuthoredEdit,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

/** The assignment outlives a removed tile until the synchronous focus notification. */
export function protectOwnedStartupText(
  draft: {
    readonly tile: StartupChatTile;
    readonly hostId: string;
    readonly userId: string;
  },
  maySave: () => boolean,
): () => void {
  const { tile } = draft;
  const clears = appliedClearCount();
  const revision = preferenceStorage.editClearRevision();
  function canSave(): boolean {
    const current = currentDesktopClearRevision();
    return (
      clears === appliedClearCount() &&
      (current === null || revision === current) &&
      maySave()
    );
  }
  function observeEdit() {
    const previous = readComposerDraftSnapshot(tile);
    return () => {
      const saved = readComposerDraftSnapshot(tile);
      if (saved.revision === previous.revision) return () => false;
      if (
        !desktopLandingSends() ||
        (saved.draftEditId !== undefined &&
          saved.draftEditId !== previous.draftEditId)
      )
        return null;
      // A retry can publish only the row this edit produced. An edit in
      // another window cannot acknowledge it, nor may we overwrite that edit.
      return () => {
        if (appliedClearCount() !== clears) return true;
        if (!canSave()) return false;
        const before = readComposerDraftSnapshot(tile);
        // Normal typing (including a correction) keeps the reset epoch.
        // An external replacement changes it, even in the same row.
        if (
          saved.draftId !== null &&
          before.draftId === saved.draftId &&
          before.resetEpoch === saved.resetEpoch &&
          before.revision >= saved.revision &&
          before.draftEditId !== undefined &&
          before.draftEditId !== saved.draftEditId
        )
          return true;
        if (
          before.draftId !== saved.draftId ||
          before.revision !== saved.revision ||
          before.draftEditId !== saved.draftEditId ||
          before.content !== saved.content
        )
          return false;
        recordComposerAuthoredEdit(tile);
        const after = readComposerDraftSnapshot(tile);
        return (
          after.draftId === saved.draftId &&
          after.revision === saved.revision &&
          after.draftEditId !== undefined &&
          after.draftEditId !== saved.draftEditId
        );
      };
    };
  }
  const unprotect = protectStartupKeys(tile, {
    hostId: draft.hostId,
    userId: draft.userId,
    canSave,
    observeEdit,
    save(text) {
      const check = observeEdit();
      const previous = readComposerDraftSnapshot(tile);
      const { content, selection } = insertStartupText(previous, text);
      useComposerDraftStore.getState().replaceDraft(tile, content, selection);
      return check();
    },
  });
  const leave = onWindowGoing(() => dropStartupKeysFor(tile));
  const clear = subscribeDraftsClear(dropStartupKeys);
  return () => {
    clear();
    leave();
    unprotect();
  };
}
