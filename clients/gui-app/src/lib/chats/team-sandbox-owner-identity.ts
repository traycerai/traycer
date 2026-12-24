import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  isPersonalSandboxHostDirectoryEntry,
  isTeamSandboxHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-rpc-routing";

export function isTeamSandboxOwner(hostId: string | null): boolean {
  if (hostId === null) return false;
  const entry = readHostDirectoryEntry(hostId);
  return entry !== null && isTeamSandboxHostDirectoryEntry(entry);
}

export function isPersonalSandboxOwner(hostId: string | null): boolean {
  if (hostId === null) return false;
  const entry = readHostDirectoryEntry(hostId);
  return entry !== null && isPersonalSandboxHostDirectoryEntry(entry);
}

/** The environment identity needed if this sandbox later serves through the pool. */
export function teamSandboxOwnerIdentity(
  hostId: string | null,
  ownerUserId: string | null,
): string | undefined {
  return ownerUserId !== null &&
    ownerUserId.startsWith("env_") &&
    isTeamSandboxOwner(hostId)
    ? ownerUserId
    : undefined;
}
