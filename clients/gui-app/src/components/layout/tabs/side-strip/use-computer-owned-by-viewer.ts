import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useHostOwnership } from "@/hooks/auth/use-host-ownership";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whether computer `hostId` is known to be the signed-in person's own: as the
 * host directory names its owner, or, for this device's own computer while
 * the directory names none, as the account says. `false` while that is not
 * known, and for a team's or another person's computer, where a task kept
 * only on that computer can't be the person's.
 */
export function useComputerOwnedByViewer(hostId: string | null): boolean {
  const entry = useHostDirectoryEntry(hostId);
  const local = entry !== null && !isRemoteHostDirectoryEntry(entry);
  const listed = entry?.owner ?? null;
  const ownership = useHostOwnership(
    local && listed === null ? hostId : null,
    local && listed === null,
  );
  const viewerId = useAuthStore((state) => state.profile?.userId ?? null);
  const owner = listed ?? ownership.data?.owner ?? null;
  return owner?.kind === "user" && viewerId !== null && owner.id === viewerId;
}
