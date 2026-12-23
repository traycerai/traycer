import { browserTabId } from "@/lib/browser-tab-identity";
import { getDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import {
  composerSurfaceKey,
  isSurfacePinDeposed,
  useSurfaceHostSelectionStore,
  type SurfacePinFleetView,
} from "@/stores/host/surface-host-selection-store";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";

/**
 * Whether the composer on `surfaceKey` acts on the computer picked there. A
 * pick never moves to another computer by itself: one that went offline or
 * left the account stays the composer's, and Send is refused there.
 *
 * A picked sandbox that is staged is asleep: Send wakes it for the message,
 * and the computer the window follows creates the task, whether or not the
 * sandbox still holds a connection.
 */
export function composerHonorsPin(
  surfaceKey: string,
  pinnedHostId: string,
  fleet: SurfacePinFleetView,
): boolean {
  const stage = readStagedSandbox(surfaceKey);
  if (stage !== null && stage.phase !== "handoff") {
    const { target } = stage;
    if (target.kind === "existing" && target.hostId === pinnedHostId)
      return false;
    return !isSurfacePinDeposed(pinnedHostId, fleet);
  }
  // Before the authority speaks for this account, no pin can be judged.
  return fleet.authorityAttached || !isSurfacePinDeposed(pinnedHostId, fleet);
}

/** Imperative counterpart of useComposerSurfaceHostPin, for draft creation. */
export function readComposerHostIdSnapshot(): string | null {
  const windowId = getDesktopEpicOwnershipBridge()?.windowId ?? browserTabId();
  const surfaceKey = composerSurfaceKey(windowId);
  const pinned = useSurfaceHostSelectionStore.getState().selections[surfaceKey];
  const authority = useSelectionAuthorityStore.getState();
  const fleet = {
    authorityAttached: authority.attached,
    leases: authority.leases,
  };
  return pinned !== undefined && composerHonorsPin(surfaceKey, pinned, fleet)
    ? pinned
    : servingComputerHostIdOf(authority);
}
