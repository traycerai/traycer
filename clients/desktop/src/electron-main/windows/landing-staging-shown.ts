import type { SelectionAuthoritySnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { isSurfacePinDeposed } from "@traycer-clients/shared/host-selection/surface-pin-deposed";
import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import {
  landingStagingSlot,
  stagingKeyHostSegment,
} from "@/stores/worktree/worktree-intent-staging-persisted";
import type { LandingStagingPlacement } from "../desktop-state/desktop-state-service";
import type { PerWindowState } from "./per-window-state";
import { isLandingDraftOpenHere } from "./landing-layout";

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
 * the authority honors it, else the computer held by the draft,
 * else both the computer that serves the app and the
 * authority's pick, and a pin the authority does not honor: the composer
 * keeps it, but a sandbox asleep there leaves the task to the serving
 * computer. The composer shows the serving computer, and the pick is
 * where it returns after a failover, so a failover alone releases neither.
 * While no computer serves, the renderer's order for a new bot can still have
 * put the draft on one it can reach or on an awake sandbox (`ruleHostId`): the
 * draft is shown there and nowhere else.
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
  if (pin === undefined && draft.heldComputerId !== undefined)
    return [draft.heldComputerId];
  const serving =
    selection?.servingPeer?.kind === "computer"
      ? selection.servingPeer.hostId
      : null;
  const pick = selection?.effectiveHostId ?? null;
  const following = followingPlacements(serving, pick, draft.ruleHostId);
  return pin === undefined ? following : [pin, ...following];
}

function followingPlacements(
  serving: string | null,
  pick: string | null,
  ruleHostId: string | undefined,
): readonly (string | null)[] {
  if (serving === null && ruleHostId !== undefined) return [ruleHostId];
  return pick === null ? [serving] : [serving, pick];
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
      if (draft === undefined || !isLandingDraftOpenHere(draft)) continue;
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
        return true;
    }
    return false;
  };
}
