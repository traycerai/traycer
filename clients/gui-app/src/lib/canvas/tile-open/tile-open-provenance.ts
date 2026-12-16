import { useCallback, useSyncExternalStore } from "react";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";

/**
 * Which tiles on this canvas somebody ASKED for in this session, as opposed to
 * the ones the persisted layout put back.
 *
 * ## Why a tile needs to know
 *
 * Opening a tile on a sleeping sandbox wakes it. That is right for a click and
 * wrong for a restore, where a canvas full of tiles would wake every sandbox
 * they sit on the moment the tab is shown.
 *
 * The two are indistinguishable from inside a tile: a restored tile and a
 * clicked one mount identically, with the same ref and the same props. What
 * separates them is whether anything CALLED the open seam for that tile in
 * this session, and that is what this records.
 *
 * ## Why the record lives in memory
 *
 * The tile refs are persisted (`partialize` in the canvas store), so a flag
 * written onto one would be restored with it and every tile would read as
 * explicitly opened on the second run. The distinction is about THIS session
 * by construction, so it lives in memory that dies with the page.
 *
 * ## What counts
 *
 * Every open goes through `openTileWithNavigation` - the seam
 * `traycer-tile-open-boundary-rules` exists to make the only one - so marking
 * there covers the click, the palette, a drag-and-drop commit, tab activation
 * and a host push alike. A host push is deliberately included: an agent asking
 * for a tile is still something asking, and the tile it asks for is one
 * somebody is about to look at.
 *
 * A tile opened in this session, closed with its epic tab and restored later
 * keeps its instance id and therefore still reads as requested. That is a
 * single stale entry, and it errs toward waking the sandbox
 * rather than toward a tile that silently refuses to.
 *
 * ## Why it notifies
 *
 * The interesting open is of a tile that is ALREADY MOUNTED. The seam mints a
 * fresh instance id per intent and dedupe routes the open onto the existing
 * tile, which is not remounted - a pinned body, so focusing it
 * re-renders nothing by itself. So a consumer that only read this at mount
 * would answer for the restore forever and never hear the open, which is the
 * user opening a tile and watching its sandbox stay asleep.
 *
 * Keep the actor of the latest request. A host push can have an explicit
 * placement gesture, but only a person's open can ask to wait for capacity.
 */
const requestedBy = new Map<string, NestedFocusProvenance>();
// Opening a new terminal can itself have already waited for the wake.
// A stale directory on mount must not turn that press into a second verb.
const satisfiedWakeIds = new Set<string>();

export function markTileWakeSatisfied(instanceId: string): void {
  satisfiedWakeIds.add(instanceId);
}

export function tileWakeSatisfied(instanceId: string): boolean {
  return satisfiedWakeIds.has(instanceId);
}

const listenersByInstanceId = new Map<string, Set<() => void>>();

/**
 * A pane can mint a different id from the intent's. Copy a completed wake
 * before notifying the tile under the id it actually received.
 */
export function markTileOpenRequested(
  instanceId: string,
  request: {
    readonly node: { readonly instanceId: string };
    readonly provenance: NestedFocusProvenance;
  },
): void {
  if (tileWakeSatisfied(request.node.instanceId))
    markTileWakeSatisfied(instanceId);
  if (requestedBy.get(instanceId) === request.provenance) return;
  requestedBy.set(instanceId, request.provenance);
  // Snapshotted, so a listener that unsubscribes while being notified cannot
  // mutate the set mid-iteration.
  for (const listener of [...(listenersByInstanceId.get(instanceId) ?? [])]) {
    listener();
  }
}

/**
 * Whether this tile instance was opened by a request in this session. `false`
 * for a tile the persisted layout restored - including on the very first
 * render, which is what a mount-time decision needs.
 */
export function wasTileOpenRequested(instanceId: string): boolean {
  return requestedBy.has(instanceId);
}

/**
 * Watch one instance's answer. Returns the unsubscribe.
 *
 * Keyed per instance rather than one global listener list because every
 * terminal tile on the canvas would otherwise re-render on every open
 * anywhere, and the answer they would re-read is unchanged for all but one.
 */
function subscribeTileOpenRequested(
  instanceId: string,
  onChange: () => void,
): () => void {
  const listeners =
    listenersByInstanceId.get(instanceId) ?? new Set<() => void>();
  listeners.add(onChange);
  listenersByInstanceId.set(instanceId, listeners);
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) listenersByInstanceId.delete(instanceId);
  };
}

/**
 * A restored tile has no requester until an open lands on it.
 *
 * `useSyncExternalStore` rather than an effect, so the first render already
 * has the right answer - a tile that WAS requested must not render one frame
 * as unrequested and start its agent a tick late.
 *
 * Here rather than beside the tile: this is the registry's own read, the two
 * would have to be edited together, and the tile that consumes it is already
 * at its complexity budget.
 */
export function useTileOpenProvenance(
  instanceId: string,
): NestedFocusProvenance | null {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeTileOpenRequested(instanceId, onChange),
    [instanceId],
  );
  const read = useCallback(
    () => requestedBy.get(instanceId) ?? null,
    [instanceId],
  );
  return useSyncExternalStore(subscribe, read, read);
}
