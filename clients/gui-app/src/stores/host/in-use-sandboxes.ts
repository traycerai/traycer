import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { readSurfacePinFleet } from "@/lib/host/surface-pin-fleet";
import { isSandboxHostId } from "@/lib/sandboxes/sandbox-host-directory";
import {
  surfaceHostKey,
  surfacePinFleetMissing,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

/**
 * Which sandboxes carry a bot a person sent, or an unsent draft that keeps
 * its host. Giving up a create stops the sandbox it made unless a surface
 * names it, and neither of these leaves a pin. The marks are entries of the
 * pin store because every window reads that one.
 */

const IN_USE_PREFIX = surfaceHostKey("in-use", "");

/** A bot was sent to `hostId`. Its mark stays until the host is removed. */
export function markSentToSandbox(hostId: string | null): void {
  if (hostId === null || !isSandboxHostId(hostId)) return;
  mark(`sent:${hostId}`, hostId);
}

/**
 * The host an unsent draft was picked for or holds, `null` once it follows
 * the rule again or is gone. `draft` is the New bot tab's draft id, or the
 * task whose New bot dialog holds the draft.
 */
export function markDraftOnSandbox(draft: string, hostId: string | null): void {
  const name = `draft:${draft}`;
  if (hostId === null) {
    unmark(`${IN_USE_PREFIX}${name}`);
    return;
  }
  // Before the directory answers, what is marked stands.
  if (readHostDirectoryEntry(hostId) === null) return;
  if (isSandboxHostId(hostId)) mark(name, hostId);
  else unmark(`${IN_USE_PREFIX}${name}`);
}

function mark(name: string, hostId: string): void {
  const { selections, setSelection } = useSurfaceHostSelectionStore.getState();
  const key = `${IN_USE_PREFIX}${name}`;
  if (selections[key] === hostId) return;
  const fleet = readSurfacePinFleet();
  for (const [other, marked] of Object.entries(selections)) {
    if (
      marked !== undefined &&
      other.startsWith(IN_USE_PREFIX) &&
      surfacePinFleetMissing(fleet, marked)
    )
      unmark(other);
  }
  setSelection(key, hostId);
}

function unmark(key: string): void {
  useSurfaceHostSelectionStore.getState().setSelection(key, null);
}
