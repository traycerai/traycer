import { draftAwaitsSandbox } from "@/components/host/sandbox-starts";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { newBotBoxOpen } from "@/lib/sandboxes/opening-tile-place";
import { forgetPlacementPick } from "@/lib/sandboxes/returned-sandbox";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";
import {
  isNewConversationDraftBegun,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  announceSurfaceHostPick,
  newBotSurfaceKey,
  newBotTaskOfStage,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

function draftOf(epicId: string) {
  return useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
}

function draftOccupied(epicId: string): boolean {
  return isNewConversationDraftBegun(draftOf(epicId), signedInUserId());
}

/**
 * The person's pick of the host for the task's New bot dialog, `null` to let
 * it follow again: kept by a draft with something in it, and by the task
 * until there is one.
 */
export function pickNewBotHost(epicId: string, hostId: string | null): void {
  const pinKey = newBotSurfaceKey(epicId);
  const pins = useSurfaceHostSelectionStore.getState();
  const drafts = useNewConversationModalStore.getState();
  if (hostId === null || !draftOccupied(epicId)) {
    drafts.setPlacedHost(epicId, null);
    pins.setSelection(pinKey, hostId);
    return;
  }
  drafts.setPlacedHost(epicId, { hostId, chosenBy: "person" });
  pins.setSelection(pinKey, null);
  // The task may have had no pin to clear.
  announceSurfaceHostPick(pinKey);
}

/** The person asked for a new sandbox here: no host chosen before it stays. */
export function releaseNewBotHost(epicId: string): void {
  pickNewBotHost(epicId, null);
}

/**
 * "Use another host" where the draft's own sandbox is asleep: it is no longer
 * the draft's then, or it would be staged again. Call it while the stage is
 * still there; `surfaceKey` may be any composer's.
 */
export function letGoOfStagedNewBotHost(surfaceKey: string): void {
  const epicId = newBotTaskOfStage(surfaceKey);
  const target = readStagedSandbox(surfaceKey)?.target;
  if (epicId === null || target?.kind !== "existing") return;
  const pinKey = newBotSurfaceKey(epicId);
  const pin = useSurfaceHostSelectionStore.getState().selections[pinKey];
  const placed = draftOf(epicId)?.placedHost?.hostId;
  if ((placed ?? pin) !== target.hostId) return;
  if (pin === undefined || pin === target.hostId) {
    releaseNewBotHost(epicId);
    return;
  }
  // The pin is on another host: the draft goes there.
  useNewConversationModalStore.getState().setPlacedHost(epicId, null);
}

/** A held host gives way to a sandbox started from a chat; a pick does not. */
export function releaseHeldNewBotHost(epicId: string): void {
  if (draftOf(epicId)?.placedHost?.chosenBy !== "hold") return;
  useNewConversationModalStore.getState().setPlacedHost(epicId, null);
}

/**
 * What was picked for an empty New bot box ends as the last one of the task
 * closes, unless a sandbox is being started for it: a change here would cancel
 * that.
 */
export function dropEmptyNewBotPick(epicId: string): void {
  if (newBotBoxOpen(epicId)) return;
  const auth = getHostBindingSnapshot()?.auth ?? null;
  if (draftOccupied(epicId) || draftAwaitsSandbox(auth, epicId, null)) return;
  releaseNewBotHost(epicId);
  forgetPlacementPick(newConversationSurfaceKey(epicId));
}

/**
 * A waiting message made its bot on `hostId`: a pin on that sandbox was that
 * message's. A pin on any other host is for a later bot.
 */
export function dropDeliveredNewBotPin(epicId: string, hostId: string): void {
  const pinKey = newBotSurfaceKey(epicId);
  const pins = useSurfaceHostSelectionStore.getState();
  if (pins.selections[pinKey] === hostId) pins.setSelection(pinKey, null);
}

/**
 * The pins a press has read, by surface key, each until it changes. The host
 * alone does not tell: it may be picked again after another one. Presses that
 * read the same pin share its entry, so one that never ends leaves nothing.
 */
const readPins = new Map<string, symbol>();

function readPin(pinKey: string, hostId: string): symbol {
  const known = readPins.get(pinKey);
  if (known !== undefined) return known;
  const pin = Symbol(pinKey);
  readPins.set(pinKey, pin);
  const stop = useSurfaceHostSelectionStore.subscribe(({ selections }) => {
    if (selections[pinKey] === hostId) return;
    readPins.delete(pinKey);
    stop();
  });
  return pin;
}

/**
 * Read at the press that makes a bot, called once the host accepted it: the
 * pin the task had at the press has done its work, and one set since belongs
 * to the next bot.
 */
export function capturedTaskPin(epicId: string): () => void {
  const pinKey = newBotSurfaceKey(epicId);
  const used = useSurfaceHostSelectionStore.getState().selections[pinKey];
  if (used === undefined) return () => undefined;
  const pin = readPin(pinKey, used);
  return () => {
    if (readPins.get(pinKey) === pin) dropDeliveredNewBotPin(epicId, used);
  };
}

/** {@link capturedTaskPin} for the dialog: a draft with its own host never used the pin. */
export function capturedNewBotPin(epicId: string): () => void {
  return draftOf(epicId)?.placedHost === undefined
    ? capturedTaskPin(epicId)
    : () => undefined;
}
