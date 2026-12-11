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
 * The host a window's landing composer shows `draft` on, by the renderer's
 * precedence: the host the draft is named for, else the window's pin while
 * the authority honors it, else the effective host.
 */
function landingPlacement(
  draft: PerWindowLandingDraft,
  pin: string | undefined,
  selection: SelectionAuthoritySnapshot | null,
): string | null {
  if (draft.namedHostId !== undefined) return draft.namedHostId;
  if (
    pin !== undefined &&
    !isSurfacePinDeposed(pin, {
      authorityAttached: selection !== null,
      leases: selection?.leases ?? [],
      membership: selection?.fleetMembership,
    })
  )
    return pin;
  return selection?.effectiveHostId ?? null;
}

/** Whether an open window still shows the draft on this slot's host. */
export function landingStagingShown(
  windows: Pick<PerWindowState, "savedLandingSnapshots">,
  isOpen: (windowId: string) => boolean,
  selection: () => SelectionAuthoritySnapshot | null,
): LandingStagingPlacement {
  return (slot, pins) => {
    const landing = landingStagingSlot(slot);
    if (landing === null) return false;
    const authority = selection();
    for (const [windowId, snapshot] of windows.savedLandingSnapshots()) {
      if (!isOpen(windowId)) continue;
      const draft = snapshot.landingDrafts.find(
        ({ id }) => id === landing.draftId,
      );
      if (draft === undefined || draft.closed === true) continue;
      const placement = landingPlacement(
        draft,
        pins.get(landingPinKey(windowId)),
        authority,
      );
      if (stagingKeyHostSegment(placement) === landing.hostSegment) return true;
    }
    return false;
  };
}
