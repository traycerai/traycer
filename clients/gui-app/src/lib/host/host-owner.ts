import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostOwnership } from "@traycer-clients/shared/host-client/host-ownership";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { queryClient } from "@/lib/query-client";
import { authQueryKeys } from "@/lib/query-keys/auth-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

export const LOCAL_OWNER_SOURCE = Symbol("local-host-owner");

/** Who owns a computer: a team or a person, by id. */
export interface HostOwnerRead {
  readonly kind: "team" | "user";
  readonly id: string;
}

/** Who owns `hostId`, or `null` while that is not known. `useHostOwner` is the hook. */
export function readHostOwner(hostId: string): HostOwnerRead | null {
  const source = readOwnerSource(hostId);
  if (source !== LOCAL_OWNER_SOURCE) {
    const kind = ownerSourceKind(source);
    const id = ownerSourceId(source);
    return kind === null || id === null ? null : { kind, id };
  }
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  const owner = queryClient
    .getQueriesData<HostOwnership>({
      queryKey: authQueryKeys.hostOwnershipAll(),
      predicate: ({ queryKey }) =>
        authQueryKeys.isHostOwnershipOf(queryKey, userId, hostId),
    })
    .find(([, ownership]) => ownership !== undefined)?.[1]?.owner;
  return owner ? { kind: owner.kind, id: owner.id } : null;
}

// A string, so the snapshot compares equal while the owner is the same.
export function readOwnerSource(
  hostId: string,
): `${HostOwnerRead["kind"]}:${string}` | typeof LOCAL_OWNER_SOURCE | null {
  const entry = readHostDirectoryEntry(hostId);
  if (entry === null) return null;
  if (entry.kind === "local") return LOCAL_OWNER_SOURCE;
  if (!isRemoteHostDirectoryEntry(entry)) return null;
  if (entry.owner !== null) return `${entry.owner.kind}:${entry.owner.id}`;
  const teamId = entry.sandbox?.ownerTeamId ?? null;
  return teamId === null ? null : `team:${teamId}`;
}

export function ownerSourceKind(
  source: string | null,
): HostOwnerRead["kind"] | null {
  if (source === null) return null;
  return source.startsWith("team:") ? "team" : "user";
}

export function ownerSourceId(source: string | null): string | null {
  return source === null ? null : source.slice(source.indexOf(":") + 1);
}
