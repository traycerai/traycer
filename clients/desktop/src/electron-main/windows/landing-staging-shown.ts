import type { SelectionAuthoritySnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { isSurfacePinDeposed } from "@traycer-clients/shared/host-selection/surface-pin-deposed";
import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import {
  landingStagingSlot,
  stagingKeyHostSegment,
} from "@/stores/worktree/worktree-intent-staging-persisted";
import type { LandingStagingPlacement } from "../desktop-state/desktop-state-service";
import type { PerWindowState } from "./per-window-state";

/**
 * The landing composer's placement pin of a window, as the renderer keys it
 * (`surfaceHostKey("composer", windowId)`).
 */
function landingPinKey(windowId: string): string {
  return `composer\u001f${windowId}`;
}

/**
 * The hosts a window's landing composer keeps `draft` on, by the renderer's
 * precedence: the host the draft is named for, else the window's pin while
 * the authority honors it, else both the computer that serves the app and the
 * authority's pick. The composer shows the serving computer, and the pick is
 * where it returns after a failover, so a failover alone releases neither.
 * `null` is a placement still unresolved: nothing serves, or the cloud does.
 * No pick while a computer serves is not unresolved - the draft is shown on
 * that computer alone.
 */
function landingPlacements(
  draft: PerWindowLandingDraft,
  pin: string | undefined,
  selection: SelectionAuthoritySnapshot | null,
): readonly (string | null)[] {
  if (draft.namedHostId !== undefined) return [draft.namedHostId];
  if (
    pin !== undefined &&
    !isSurfacePinDeposed(pin, {
      authorityAttached: selection !== null,
      leases: selection?.leases ?? [],
      membership: selection?.fleetMembership,
    })
  )
    return [pin];
  const serving =
    selection?.servingPeer?.kind === "computer"
      ? selection.servingPeer.hostId
      : null;
  const pick = selection?.effectiveHostId ?? null;
  return pick === null ? [serving] : [serving, pick];
}

/**
 * A saved row only counts as a placement while its window and draft are open.
 * A registered window closing is evidence of a placement leaving; a saved
 * window still waiting to open at startup is not.
 */
export function reconcileLandingPlacement(
  windows: Pick<PerWindowState, "savedLandingSnapshots">,
  isOpen: (windowId: string) => boolean,
  selection: () => SelectionAuthoritySnapshot | null,
): LandingStagingPlacement {
  const registered = new Set<string>();
  return (slot, pins) => {
    const landing = landingStagingSlot(slot);
    if (landing === null) return "pending";
    const authority = selection();
    let known = false;
    let pending = false;
    for (const [windowId, snapshot] of windows.savedLandingSnapshots()) {
      const open = isOpen(windowId);
      if (open) registered.add(windowId);
      const draft = snapshot.landingDrafts.find(
        ({ id }) => id === landing.draftId,
      );
      if (draft === undefined || !registered.has(windowId)) continue;
      known = true;
      if (!open || draft.closed === true) continue;
      const placements = landingPlacements(
        draft,
        pins.get(landingPinKey(windowId)),
        authority,
      );
      if (
        placements.some(
          (host) => stagingKeyHostSegment(host) === landing.hostSegment,
        )
      )
        return "shown";
      if (placements.includes(null)) pending = true;
    }
    // A draft can stage before its first projection, or drop its row
    // temporarily while a launch is pending. Wait for a placement or a retirement.
    return known && !pending ? "unshown" : "pending";
  };
}
