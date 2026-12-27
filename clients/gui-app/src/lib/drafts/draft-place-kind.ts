import { readHostOwner, type HostOwnerRead } from "@/lib/host/host-owner";
import { draftPlaceKey } from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Where the drafts for a computer are kept. A person's computer keeps them
 * itself (`"host"`). For a team's they are the person's own rows in the cloud,
 * whichever Traycer that computer runs. While the owner is not known they stay
 * where this device last saved them, and a computer has to list drafts before
 * it is sent any (`"unconfirmed-host"`), which a team's refuses.
 */
export type DraftPlaceKind = "host" | "unconfirmed-host" | "cloud";

export function draftPlaceKind(hostId: string): DraftPlaceKind {
  return draftPlaceKindFor(hostId, readHostOwner(hostId));
}

export function draftPlaceKindFor(
  hostId: string,
  owner: HostOwnerRead | null,
): DraftPlaceKind {
  if (owner !== null) return owner.kind === "team" ? "cloud" : "host";
  return savedToCloud(hostId) ? "cloud" : "unconfirmed-host";
}

/** Whether this device last saved the signed-in account's drafts to the cloud. */
function savedToCloud(hostId: string): boolean {
  try {
    return window.localStorage.getItem(recordKey(hostId)) === "cloud";
  } catch {
    return false;
  }
}

// A storage event covers changes made in another window. The window that
// completed the listing hears its own change directly.
const listeners = new Set<(key: string | null) => void>();

export function subscribeDraftPlace(
  hostId: string,
  notify: () => void,
): () => void {
  const changed = (key: string | null) => {
    if (key === null || key === recordKey(hostId)) notify();
  };
  const onStorage = (event: StorageEvent) => changed(event.key);
  listeners.add(changed);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(changed);
    window.removeEventListener("storage", onStorage);
  };
}

export function rememberDraftPlace(
  hostId: string,
  place: "host" | "cloud",
): void {
  if (savedToCloud(hostId) === (place === "cloud")) return;
  const key = recordKey(hostId);
  try {
    if (place === "cloud") window.localStorage.setItem(key, place);
    else window.localStorage.removeItem(key);
  } catch {
    // Without storage the owner alone decides, once it is known.
    return;
  }
  for (const notify of listeners) notify(key);
}

function recordKey(hostId: string): string {
  return draftPlaceKey(
    useAuthStore.getState().contextMetadata?.userId ?? null,
    hostId,
  );
}
