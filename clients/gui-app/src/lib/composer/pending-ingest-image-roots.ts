/**
 * GC roots for image bytes that are STORED but not yet referenced by any
 * document.
 *
 * Hold each hash as soon as LandingImageWrite.put returns until insertion
 * transfers ownership to a document or the batch fails. A slow sibling delays
 * insertion of the whole batch. Registered hashes count toward the live image
 * budget and keep bytes rooted. A capacity reservation alone cannot do that.
 * Reconciliation can release a session cache entry and delete its bytes on the
 * next sweep, leaving an inserted hash that cannot resolve or upload.
 */
import { registerExtraImageRootSource } from "@/lib/composer/landing-image-budget";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";

const hashesByHolder = new Map<string, Set<string>>();

let holderSequence = 0;

/**
 * Mint a holder id for ONE acquisition. `label` names the call site for
 * debugging; the sequence is what makes the id unique.
 *
 * Generate ids here because surfaces, rows and revisions can overlap across
 * acquisitions. With a shared key the first cleanup releases hashes still
 * needed by the second. Local hits are especially vulnerable because no request
 * will rewrite missing bytes.
 */
export function mintPendingIngestHolderId(label: string): string {
  holderSequence += 1;
  return `${label}#${holderSequence}`;
}

/**
 * Root `hash` under `holderId` from now until that holder is released. Called
 * per hash as each completes, not once per batch, so an early finisher is
 * covered for the whole time its siblings are still running.
 *
 * `holderId` must come from `mintPendingIngestHolderId` - see its docs for
 * what a shared key costs.
 */
export function holdPendingIngestImageHash(
  holderId: string,
  hash: string,
): void {
  const existing = hashesByHolder.get(holderId);
  if (existing === undefined) {
    hashesByHolder.set(holderId, new Set([hash]));
    return;
  }
  existing.add(hash);
}

/**
 * Release every hash held under `holderId`.
 *
 * Must run on EVERY exit from the batch - inserted, not inserted, thrown,
 * aborted - or these bytes are pinned for the life of the renderer. The
 * insertion path releases only after insertion has happened, so custody passes
 * to the document's own root with no gap.
 */
export function releasePendingIngestImageHashes(holderId: string): void {
  if (!hashesByHolder.delete(holderId)) return;
  // Same edge as `releaseComposerContentImageRoots`: dropping the last root for
  // a hash is what MAKES it an orphan, and a sweep that ran while this hold
  // stood saw it as rooted and kept the bytes. Without a sweep on this edge the
  // reclaim waits on an unrelated later one. Debounced, so a burst costs one.
  scheduleLandingImageReconcile();
}

export function pendingIngestImageHashRoots(): ReadonlyArray<string> {
  const hashes: string[] = [];
  for (const held of hashesByHolder.values()) hashes.push(...held);
  return hashes;
}

export function __resetPendingIngestImageRootsForTests(): void {
  hashesByHolder.clear();
}

registerExtraImageRootSource({ hashes: pendingIngestImageHashRoots });
