import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { readSurfacePinFleet } from "@/lib/host/surface-pin-fleet";
import { browserTabId } from "@/lib/browser-tab-identity";
import { getDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import {
  composerSurfaceKey,
  isSurfacePinDeposed,
  landingDraftOwnSurfaceKey,
  surfacePinFleetMissing,
  useSurfaceHostSelectionStore,
  type SurfacePinFleetView,
} from "@/stores/host/surface-host-selection-store";
import { isStartPageSurfaceKey } from "@/stores/host/surface-host-key";
import {
  readStagedSandbox,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { suggestionIsEditable } from "@/lib/sandboxes/sandbox-suggestions";
import { readInstalledNewTaskHost } from "@/lib/composer/new-task-host-reader";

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
  return stageHonorsPin(readStagedSandbox(surfaceKey), pinnedHostId, fleet);
}

/** The same decision for a render that already observes the stage. */
export function stageHonorsPin(
  stage: StagedSandbox | null,
  pinnedHostId: string,
  fleet: SurfacePinFleetView,
): boolean {
  if (stage !== null && stage.phase !== "handoff") {
    const { target } = stage;
    if (target.kind === "existing" && target.hostId === pinnedHostId)
      return false;
    return !isSurfacePinDeposed(pinnedHostId, fleet);
  }
  // Before the authority speaks for this account, no pin can be judged.
  return fleet.authorityAttached || !isSurfacePinDeposed(pinnedHostId, fleet);
}

/**
 * Whether a task's pin still names the host of its next bot. As on a composer,
 * one that is down keeps it; one that left the account does not.
 */
export function taskPinStands(
  pinnedHostId: string,
  fleet: SurfacePinFleetView,
): boolean {
  return (
    (fleet.authorityAttached || !isSurfacePinDeposed(pinnedHostId, fleet)) &&
    !surfacePinFleetMissing(fleet, pinnedHostId)
  );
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
  if (pinned === besideHostId || pinned !== readComposerPickSnapshot())
    pins.setSelection(key, null);
}

/** The host picked on the Start page while it is in force. */
function readHonoredPick(): string | null {
  const surfaceKey = windowSurfaceKey();
  const pinned = useSurfaceHostSelectionStore.getState().selections[surfaceKey];
  const { attached, leases } = useSelectionAuthorityStore.getState();
  return pinned !== undefined &&
    composerHonorsPin(surfaceKey, pinned, {
      authorityAttached: attached,
      leases,
    })
    ? pinned
    : null;
}

/**
 * The pick, else the serving computer: where saved drafts live. They never
 * move to the host a new task would start on (`readComposerHostIdSnapshot`).
 */
export function readComposerPickSnapshot(): string | null {
  return (
    readHonoredPick() ??
    servingComputerHostIdOf(useSelectionAuthorityStore.getState())
  );
}

/**
 * Whether a sandbox the person staged takes the Start page's send: on the
 * window's key, or on the draft's own once something is typed. A suggestion
 * nobody typed under does not count.
 */
export function startPageStagedAhead(
  windowStage: StagedSandbox | null,
  draftStage: StagedSandbox | null,
): boolean {
  return [windowStage, draftStage].some(
    (stage) => stage !== null && !suggestionIsEditable(stage),
  );
}

/** An outage is not evidence that the draft lost access to the computer. */
export function heldLandingComputer(
  hostId: string | undefined,
  fleet: SurfacePinFleetView,
  foreignHostId: string | null | undefined,
): string | null {
  return hostId === undefined ||
    hostId === foreignHostId ||
    surfacePinFleetMissing(fleet, hostId)
    ? null
    : hostId;
}

/**
 * Imperative counterpart of `useComposerSurfaceHostPin`: the host a new task
 * starts on from `draftId`, or from a draft about to be made (`null`).
 */
export function readComposerHostIdSnapshot(
  draftId: string | null,
): string | null {
  return readComposerPlacementSnapshot(draftId).hostId;
}

/**
 * {@link readComposerHostIdSnapshot}, and whether `newBotHost` chose that host
 * without it serving the app.
 */
export function readComposerPlacementSnapshot(draftId: string | null): {
  readonly hostId: string | null;
  readonly byRule: boolean;
} {
  const picked = readHonoredPick();
  if (picked !== null) return { hostId: picked, byRule: false };
  const staged = startPageStagedAhead(
    readStagedSandbox(windowSurfaceKey()),
    draftId === null
      ? null
      : readStagedSandbox(landingDraftOwnSurfaceKey(draftId)),
  );
  const { hostId, tier, foreignHostId } = readInstalledNewTaskHost(staged);
  if (draftId !== null && !staged) {
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((row) => row.id === draftId);
    const held = heldLandingComputer(
      draft?.heldComputerId,
      readSurfacePinFleet(),
      foreignHostId,
    );
    if (held !== null) return { hostId: held, byRule: false };
  }
  return { hostId, byRule: tier !== null && tier !== "effective" };
}

/** Picks `hostId` in this window's composer, as its own host picker does. */
export function pickComposerHost(hostId: string): void {
  useSurfaceHostSelectionStore
    .getState()
    .setSelection(windowSurfaceKey(), hostId);
}
