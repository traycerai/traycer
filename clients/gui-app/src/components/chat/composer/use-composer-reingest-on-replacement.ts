import { useEffect, useRef } from "react";

import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

/**
 * Restarts the pending-image rewrite whenever this composer gets a document it
 * has not scanned yet.
 *
 * A host draft can replace an empty document after readiness. syncContent emits
 * no change callback, so use resetEpoch to restart image processing. Otherwise
 * one pending image can block saving later edits.
 *
 * So the key is the PAIR: this editor instance, and this replacement
 * generation. `editorReadyTick` is a counter rather than a boolean precisely so
 * a torn-down and re-created editor re-fires, which keeps the remount case
 * covered. Start only here to avoid duplicate jobs on first readiness.
 *
 * Call it AFTER `useChatComposerDraft`, so the reset bridge's own effect has
 * already installed the replacement by the time this one runs in the same
 * commit. Idempotent regardless: `LandingImageWrite.put` is content-addressed and
 * single-flight, and the rewrite is by node id.
 *
 * Test the hook itself so a copied effect cannot hide a missing dependency.
 */
export function useComposerReingestOnReplacement(args: {
  readonly address: ChatDraftAddress;
  readonly editorReadyTick: number;
  readonly enabled?: boolean;
  readonly reingestPendingImages: () => void;
}): void {
  const {
    address,
    editorReadyTick,
    reingestPendingImages,
    enabled = true,
  } = args;
  const draftResetEpoch = useComposerDraftStore(
    (state) => selectComposerDraft(state.drafts, address)?.resetEpoch ?? 0,
  );
  const reingestedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || editorReadyTick === 0) return;
    const key = `${String(editorReadyTick)}:${String(draftResetEpoch)}`;
    if (reingestedKeyRef.current === key) return;
    reingestedKeyRef.current = key;
    reingestPendingImages();
  }, [draftResetEpoch, editorReadyTick, enabled, reingestPendingImages]);
}
