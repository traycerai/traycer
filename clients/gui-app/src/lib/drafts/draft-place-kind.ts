import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { readHostOwner, type HostOwnerRead } from "@/lib/host/host-owner";
import { draftPlaceKey } from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Where the drafts for a computer are kept. A person's computer keeps them
 * itself (`"host"`). A team's keeps none: they are the person's own rows in the
 * cloud. While the owner is not known they stay where this device last saved
 * them, and a computer has to list drafts before it is sent any
 * (`"unconfirmed-host"`), which a team's refuses.
 *
 * A team's computer whose Traycer is older still keeps the drafts itself. The
 * cloud can hold some of them too ({@link cloudCanHoldDrafts}).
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
  const saved = savedDraftPlace(hostId);
  // A computer that sleeps has not answered, and its drafts are saved all the
  // same: to the cloud, unless this device knows it as one that keeps them.
  const older = leavesToCloud === null ? saved === "team-host" : !leavesToCloud;
  if (owner !== null) return owner.kind === "team" && !older ? "cloud" : "host";
  return saved === "cloud" && !older ? "cloud" : "unconfirmed-host";
}

/**
 * Whether the cloud can hold drafts for a computer, also for one that keeps them
 * itself. A team's with an older Traycer does that, and any device that did not
 * know it yet saved to the cloud until its first answer.
 */
export function cloudCanHoldDrafts(hostId: string): boolean {
  const owner = readHostOwner(hostId);
  return owner === null
    ? savedDraftPlace(hostId) !== null
    : owner.kind === "team";
}

/**
 * Where this device last saved the signed-in account's drafts for a team's
 * computer; `null` for a person's, and before the first save.
 */
type SavedDraftPlace = "cloud" | "team-host" | null;

function savedDraftPlace(hostId: string): SavedDraftPlace {
  try {
    const saved = window.localStorage.getItem(recordKey(hostId));
    return saved === "cloud" || saved === "team-host" ? saved : null;
  } catch {
    return null;
  }
}

export function rememberDraftPlace(
  hostId: string,
  place: "host" | "cloud",
): void {
  const saved = placeToRemember(hostId, place);
  if (savedDraftPlace(hostId) === saved) return;
  try {
    if (saved === null) window.localStorage.removeItem(recordKey(hostId));
    else window.localStorage.setItem(recordKey(hostId), saved);
  } catch {
    // Without storage the owner alone decides, once it is known.
  }
}

function placeToRemember(
  hostId: string,
  place: "host" | "cloud",
): SavedDraftPlace {
  if (place === "cloud") return place;
  return readHostOwner(hostId)?.kind === "team" ? "team-host" : null;
}

function recordKey(hostId: string): string {
  return draftPlaceKey(
    useAuthStore.getState().contextMetadata?.userId ?? null,
    hostId,
  );
}
