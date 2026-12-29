import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  replacingLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { appLogger, describeLogError } from "@/lib/logger";
import type { TabRef } from "@/stores/tabs/types";

/**
 * The fork rule for a landing draft this host does not own: carry its
 * content into a fresh draft of this host's own (with `supersedes` naming
 * the original), re-key the tab onto it, and retire the original locally.
 * The copy adopts and publishes through the normal path, and where that
 * path has no host to publish to it stays a local draft - the same fallback
 * every new draft already has. Nothing is shown; the user keeps typing into
 * what reads as the same draft.
 *
 * The original is retired here, not deleted: the fork's first publish makes
 * its host retract the original's cloud row, and the owner host tombstones
 * (or re-mints) its local row from there. The retirement receipt keeps the
 * original from being ingested back onto this device as a duplicate.
 *
 * Returns the new draft id, or `null` when the source no longer exists (or
 * the fork was refused mid-transaction, which leaves the source and its
 * tab exactly as they were).
 */
export function forkLandingDraftInPlace(sourceId: string): string | null {
  // The fork and its source are one draft, open together until the source
  // is retired.
  return replacingLandingDraft(() => forkInPlace(sourceId, false));
}

/** A competing edit stays on the host and must remain eligible for a later listing. */
export function copyConflictingLandingDraft(sourceId: string): string | null {
  return replacingLandingDraft(() => forkInPlace(sourceId, true));
}

function forkInPlace(sourceId: string, preserveSource: boolean): string | null {
  const nextId = allocateLandingDraftId();
  let replaced: TabRef | null;
  try {
    replaced = tabCommandCoordinator.replaceDraftWithDraft({
      previousDraftId: sourceId,
      preserveSource,
      nextDraftId: nextId,
    });
  } catch (error: unknown) {
    appLogger.warn("[draft-fork] landing fork refused", {
      draftId: sourceId,
      error: describeLogError(error),
    });
    return null;
  }
  if (replaced !== null) return nextId;
  // No strip item for the source (a surface outside the strip): the store
  // alone carries the fork, and the active draft follows it.
  const store = useLandingDraftStore.getState();
  if (
    !store.forkDraft(preserveSource ? { preserve: sourceId } : sourceId, nextId)
  )
    return null;
  if (preserveSource) store.dropLocalMirror(sourceId);
  else store.applyHostDelete(sourceId);
  return nextId;
}
