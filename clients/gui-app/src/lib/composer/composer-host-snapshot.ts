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
import { isStartPageSurfaceKey } from "@/stores/host/surface-host-key";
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

function windowSurfaceKey(): string {
  return composerSurfaceKey(
    getDesktopEpicOwnershipBridge()?.windowId ?? browserTabId(),
  );
}

/**
 * "Use another host" goes to the host the Start page is on. A picked sandbox
 * that is asleep, or the one the action stands beside, is no longer the pick
 * then, or it would be staged again. Call it while the stage is still there.
 */
export function letGoOfPickedSandbox(
  surfaceKey: string,
  besideHostId: string | null,
): void {
  if (!isStartPageSurfaceKey(surfaceKey)) return;
  const key = windowSurfaceKey();
  const pins = useSurfaceHostSelectionStore.getState();
  const pinned = pins.selections[key];
  if (pinned === undefined) return;
  if (pinned === besideHostId || pinned !== readComposerHostIdSnapshot())
    pins.setSelection(key, null);
}

/** Imperative counterpart of useComposerSurfaceHostPin, for draft creation. */
export function readComposerHostIdSnapshot(): string | null {
  const surfaceKey = windowSurfaceKey();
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

/** Picks `hostId` in this window's composer, as its own host picker does. */
export function pickComposerHost(hostId: string): void {
  useSurfaceHostSelectionStore
    .getState()
    .setSelection(windowSurfaceKey(), hostId);
}
