/**
 * GC roots for image bytes referenced by composer content that lives NOWHERE
 * ELSE - not in a persisted draft row, not in a chat session store slice.
 *
 * `landing-image-gc.reconcile` deletes every stored hash outside the live
 * roots. Its root sources cover the persisted surfaces (composer-draft rows,
 * new-chat rows, stash entries) and the chat session's pending annotations.
 * Two kinds of content are outside all of them and would be reaped while still
 * needed:
 *
 *  - **The inline message editor's document.** `currentContent` lives in the
 *    tile's own `chatTileUiReducer` state (`chat-tile-session-state.ts`) and is
 *    written to no store until Submit.
 *  - **Content captured for an in-flight submit preparation.** Between the
 *    capture and the send, the surface's own draft row may already have been
 *    replaced or cleared; the reconcile that runs in that window must not
 *    delete the bytes the send is on its way to inline.
 *
 * ## Shape
 *
 * Callers replace content snapshots on edits. Derive hashes during debounced
 * reconciliation to avoid walking the document on every keystroke.
 *
 * ## Releasing is as load-bearing as registering
 *
 * A holder that is never released pins its bytes for the life of the renderer,
 * which is the quiet version of the leak this whole module exists to bound. So
 * every registration is keyed by a per-INSTANCE id, and each call site pairs it
 * with a release on the path that ends the hold - an effect cleanup for the
 * editor, a `finally` for the preparation.
 */
import type { JsonContent } from "@traycer/protocol/common/registry";

import { collectImageAtoms } from "@/lib/composer/image-atoms";
import {
  registerContentRootSource,
  registerExtraImageSizeSource,
} from "@/lib/composer/landing-image-budget";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";

const contentByHolder = new Map<string, JsonContent>();

/**
 * Record (or update) one holder's content. Idempotent per key: a holder that
 * re-registers on every document change replaces its own entry rather than
 * accumulating.
 */
export function holdComposerContentImageRoots(
  holderId: string,
  content: JsonContent,
): void {
  contentByHolder.set(holderId, content);
}

/**
 * Withdraw one holder's claim. Safe to call for a key that never registered.
 *
 * Schedule a debounced sweep because releasing the last root can orphan bytes
 * that an earlier sweep kept. A burst of releases needs only one sweep.
 */
export function releaseComposerContentImageRoots(holderId: string): void {
  if (!contentByHolder.delete(holderId)) return;
  scheduleLandingImageReconcile();
}

/** Every document a live holder still needs the bytes of. */
export function heldComposerContents(): ReadonlyArray<JsonContent> {
  return [...contentByHolder.values()];
}

/**
 * Run one in-flight submit preparation with `content` held as a GC root for
 * exactly as long as it takes, then release and settle on EVERY path.
 *
 * Keep `try`/`finally` here so the React Compiler can memoize submit hooks.
 * It cannot lower a `try` without `catch`. Pass the pending-flag reset as
 * `onSettled` so hooks need no `finally` of their own. Let `run` rejections
 * propagate so a failed send cannot disappear silently.
 *
 * ## The key is per ACQUISITION, not per surface
 *
 * `label` names the call site for debugging; the registry key is that label
 * plus a fresh token. A caller's own identity is a poor key for a hold whose
 * lifetime is one async call, because two holds can legitimately overlap under
 * it: a composer remounted under the same `taskId` while the previous
 * preparation is still awaiting `run()`, or two canvas tiles showing the same
 * chat. The second `hold` would overwrite the first's entry and the FIRST
 * `finally` would then delete the second's - releasing a root while the
 * preparation that needs it is still running, which is the reap this module
 * exists to prevent. Minting the key here rather than asking each caller to is
 * deliberate: there is no correct caller-supplied value, so there is nothing
 * for a caller to get wrong.
 */
let scopedHolderSequence = 0;

export async function withHeldComposerContentImageRoots(
  label: string,
  content: JsonContent,
  run: () => Promise<void>,
  onSettled: () => void,
): Promise<void> {
  scopedHolderSequence += 1;
  const holderId = `${label}#${scopedHolderSequence}`;
  holdComposerContentImageRoots(holderId, content);
  try {
    await run();
  } finally {
    releaseComposerContentImageRoots(holderId);
    onSettled();
  }
}

export function __resetComposerContentImageRootsForTests(): void {
  contentByHolder.clear();
}

/**
 * What every live holder's nodes DECLARE they weigh.
 *
 * The other half of the same registration. Roots are charged by
 * `rootByteCost`, whose second answer is the content's own `size` - but the
 * budget can only read content it has been given, and a hashes-only source
 * gives it none. Without this, every image a holder is protecting falls
 * through to the per-image CEILING for as long as the hold lasts, even though
 * the node says exactly how big it is: an inline edit of a 3 MiB attachment is
 * billed the ceiling instead, and each concurrent hold repeats the error.
 *
 * `collectImageAtoms`, because this needs the atom's `size` and not only its
 * digest. A node with no declared
 * size contributes 0 and falls back to the ceiling, which is the same answer it
 * had before - "declares nothing" is not "declares zero", and `rootByteCost`
 * treats a 0 as absent for exactly that reason.
 */
function composerContentImageDeclaredSizes(): ReadonlyMap<string, number> {
  const sizeByHash = new Map<string, number>();
  for (const content of contentByHolder.values()) {
    for (const atom of collectImageAtoms(content)) {
      if (atom.hash === null) continue;
      if (!sizeByHash.has(atom.hash)) sizeByHash.set(atom.hash, atom.size ?? 0);
    }
  }
  return sizeByHash;
}

registerContentRootSource({ contents: heldComposerContents });
registerExtraImageSizeSource({
  declaredSizes: composerContentImageDeclaredSizes,
});
