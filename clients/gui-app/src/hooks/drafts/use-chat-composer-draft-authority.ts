import { useCallback } from "react";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  type ComposerDraftFork,
  composerDraftRowIsForeign,
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  useDraftAuthorityControl,
  type DraftAuthorityControl,
} from "./use-draft-authority";

/**
 * The fork rule for the chat composer. A chat draft names a surface that
 * exists only on the chat's host, so a foreign row here is this host's own
 * row demoted to a replica (or one another host owns): the first edit
 * re-keys it (`detachDraftIdentity`) - the content stays, a fresh id is
 * minted with `supersedes` naming the old one, and the keystroke lands on
 * the fresh row. Nothing is shown.
 */
export function useChatComposerDraftAuthority(args: {
  readonly address: ChatDraftAddress;
  readonly tabHostId: string;
}): DraftAuthorityControl<ComposerDraftFork | null> {
  const { address, tabHostId } = args;
  const isForeign = useCallback((): boolean => {
    const row = selectComposerDraft(
      useComposerDraftStore.getState().drafts,
      address,
    );
    if (row === undefined || row.draftId === null) return false;
    return composerDraftRowIsForeign(row, tabHostId);
  }, [address, tabHostId]);
  const fork = useCallback(
    () => useComposerDraftStore.getState().detachDraftIdentity(address),
    [address],
  );
  return useDraftAuthorityControl({ isForeign, fork });
}
