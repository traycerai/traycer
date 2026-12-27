import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";

/** A computer as the directory lists it, with `owner` for its owner. */
export function listedComputer(
  hostId: string,
  owner: HostDirectoryEntry["owner"],
): HostDirectoryEntry {
  return { ...mockLocalHostEntry, hostId, owner };
}

export function personComputer(hostId: string): HostDirectoryEntry {
  return listedComputer(hostId, { kind: "user", id: "viewer" });
}

export function teamComputer(
  hostId: string,
  teamId: string,
): HostDirectoryEntry {
  return listedComputer(hostId, { kind: "team", id: teamId, name: teamId });
}
