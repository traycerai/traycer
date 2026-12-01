import type { SelectionAuthoritySnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { isSurfacePinDeposed } from "@traycer-clients/shared/host-selection/surface-pin-deposed";
import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import type { PerWindowState } from "./per-window-state";

/**
 * The landing composer's placement pin of a window, as the renderer keys it
 * (`surfaceHostKey("composer", windowId)`).
 */
function landingPinKey(windowId: string): string {
  return `composer\u001f${windowId}`;
}

/** The host and draft a landing staging slot names; `null` for another surface's slot. */
function landingSlot(
  slot: string,
): { readonly hostId: string; readonly draftId: string } | null {
  const match = /^landing:([^:]+):(.+)$/u.exec(slot);
  if (match === null) return null;
  return { hostId: decodeURIComponent(match[1]), draftId: match[2] };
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

/**
 * Whether an open window other than `windowId` still shows the landing draft
 * `slot` names on `slot`'s host. A closed window's saved snapshot and a draft
 * closed to History show nothing.
 */
export function landingStagingShownElsewhere(
  windows: Pick<PerWindowState, "savedLandingSnapshots"> | null,
  windowId: string | null,
  isOpen: (windowId: string) => boolean,
  selection: () => SelectionAuthoritySnapshot | null,
): (slot: string, pins: ReadonlyMap<string, string>) => boolean {
  return (slot, pins) => {
    const landing = landingSlot(slot);
    if (windows === null || landing === null) return false;
    for (const [other, snapshot] of windows.savedLandingSnapshots()) {
      if (other === windowId || !isOpen(other)) continue;
      const draft = snapshot.landingDrafts.find(
        ({ id }) => id === landing.draftId,
      );
      if (
        draft !== undefined &&
        draft.closed !== true &&
        landingPlacement(draft, pins.get(landingPinKey(other)), selection()) ===
          landing.hostId
      )
        return true;
    }
    return false;
  };
}
