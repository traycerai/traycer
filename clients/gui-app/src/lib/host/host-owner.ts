import type { HostOwnership } from "@traycer-clients/shared/host-client/host-ownership";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { queryClient } from "@/lib/query-client";
import { authQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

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

/** Why a message that waited came back instead of going out. */
export const HOST_OWNER_CHANGED_MESSAGE =
  "This computer has a new owner, so your message wasn't sent.";

/**
 * Whether `hostId` has another owner than when a message was pressed. A
 * message saved without an owner, and an owner that cannot be read now, are
 * not a change.
 */
export function hostOwnerChanged(
  saved: HostOwnerRead | null | undefined,
  hostId: string,
): boolean {
  if (!saved) return false;
  const now = readHostOwner(hostId);
  return now !== null && (now.kind !== saved.kind || now.id !== saved.id);
}

/** The owner to keep with a message, without the name a directory row adds. */
export function hostOwnerAtPress(hostId: string): HostOwnerRead | null {
  const owner = readHostOwner(hostId);
  return owner === null ? null : { kind: owner.kind, id: owner.id };
}

/** The computer a send was pressed for, with its owner then. */
export interface PressedHost {
  readonly hostId: string | null;
  readonly owner: HostOwnerRead | null;
}

export function pressedHost(hostId: string | null): PressedHost {
  return { hostId, owner: hostId === null ? null : hostOwnerAtPress(hostId) };
}

/** The owner to keep with a send to `hostId`: the press's, unless it named another computer. */
export function pressedHostOwner(
  pressed: PressedHost | undefined,
  hostId: string,
): HostOwnerRead | null {
  return pressed?.hostId === hostId ? pressed.owner : hostOwnerAtPress(hostId);
}
