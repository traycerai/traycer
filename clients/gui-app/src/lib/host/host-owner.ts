import type { HostOwnership } from "@traycer-clients/shared/host-client/host-ownership";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { queryClient } from "@/lib/query-client";
import { authQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/** Who owns a computer: a team or a person, by id. */
export interface HostOwnerRead {
  readonly kind: "team" | "user";
  readonly id: string;
}

/**
 * What the host directory says about `hostId`'s owner. `"local"` is this
 * machine's own host, whose owner is a separate read; `null` is not known.
 */
export function directoryHostOwner(
  hostId: string,
): HostOwnerRead | "local" | null {
  const entry = readHostDirectoryEntry(hostId);
  if (entry === null) return null;
  if (entry.kind === "local") return "local";
  if (!isRemoteHostDirectoryEntry(entry)) return null;
  if (entry.owner !== null) return entry.owner;
  const teamId = entry.sandbox?.ownerTeamId ?? null;
  return teamId === null ? null : { kind: "team", id: teamId };
}

/**
 * `useHostOwner` for code that is not a component. `null` is "not known", never
 * "a person": this machine's host answers once a mounted surface has read its
 * owner.
 */
export function readHostOwner(hostId: string): HostOwnerRead | null {
  const owner = directoryHostOwner(hostId);
  if (owner !== "local") return owner;
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  if (userId === null) return null;
  return (
    queryClient.getQueryCache().find<HostOwnership>({
      queryKey: authQueryKeys.hostOwnershipAll(),
      exact: false,
      predicate: ({ queryKey, state }) =>
        state.data !== undefined &&
        queryKey.at(-2) === userId &&
        queryKey.at(-1) === hostId,
    })?.state.data?.owner ?? null
  );
}
