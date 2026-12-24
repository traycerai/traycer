import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  readHostOwner,
  type HostOwnerRead,
} from "@/hooks/sandboxes/use-on-team-sandbox";
import { draftPlaceKey } from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Where the drafts for a computer are kept. A person's computer keeps them
 * itself (`"host"`). A team's keeps none: they are the person's own rows in the
 * cloud. While the owner is not known they stay where this device last saved
 * them, and a computer has to list drafts before it is sent any
 * (`"unconfirmed-host"`), which a team's refuses.
 *
 * A team's computer whose Traycer is older still keeps the drafts itself.
 */
export type DraftPlaceKind = "host" | "unconfirmed-host" | "cloud";

/**
 * Whether the Traycer of a team's computer leaves its drafts to the cloud and
 * hands over the ones it still holds, as every one that serves this method
 * does. `null` before the computer's first answer in this app run.
 */
export function leavesTeamDraftsToCloud(hostId: string): boolean | null {
  return getNegotiatedHostMethods(hostId)?.has("drafts.findFiles") ?? null;
}

export function draftPlaceKind(hostId: string): DraftPlaceKind {
  return draftPlaceKindFor(
    hostId,
    readHostOwner(hostId),
    leavesTeamDraftsToCloud(hostId),
  );
}

export function draftPlaceKindFor(
  hostId: string,
  owner: HostOwnerRead | null,
  leavesToCloud: boolean | null,
): DraftPlaceKind {
  // A computer that sleeps has not answered, and its drafts are saved all the same.
  const older = leavesToCloud === false;
  if (owner !== null) return owner.kind === "team" && !older ? "cloud" : "host";
  return savedDraftsToCloud(hostId) && !older ? "cloud" : "unconfirmed-host";
}

/** Whether this device last saved the signed-in account's drafts for `hostId` to the cloud. */
function savedDraftsToCloud(hostId: string): boolean {
  try {
    return window.localStorage.getItem(recordKey(hostId)) !== null;
  } catch {
    return false;
  }
}

export function rememberDraftPlace(
  hostId: string,
  place: "host" | "cloud",
): void {
  if (savedDraftsToCloud(hostId) === (place === "cloud")) return;
  try {
    if (place === "cloud") {
      window.localStorage.setItem(recordKey(hostId), place);
    } else {
      window.localStorage.removeItem(recordKey(hostId));
    }
  } catch {
    // Without storage the owner alone decides, once it is known.
  }
}

function recordKey(hostId: string): string {
  return draftPlaceKey(
    useAuthStore.getState().contextMetadata?.userId ?? null,
    hostId,
  );
}
