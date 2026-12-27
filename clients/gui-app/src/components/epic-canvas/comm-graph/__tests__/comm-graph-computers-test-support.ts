import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";

/** The signed-in person these suites use, as the owner of a computer. */
export const PERSON_OWNER: HostOwnerPrincipal = { kind: "user", id: "user-1" };

/** A dialable computer of `owner`'s, as the directory lists it. */
export function computer(
  hostId: string,
  owner: HostOwnerPrincipal,
): RemoteHostDirectoryEntry {
  return { ...remoteEntry(hostId, null), owner };
}

/** The same computer once the registry says it is offline: nobody to ask. */
export function offlineComputer(
  hostId: string,
  owner: HostOwnerPrincipal,
): RemoteHostDirectoryEntry {
  const online = computer(hostId, owner);
  return {
    ...online,
    transportDialability: "not-dialable",
    remoteStatus: {
      ...online.remoteStatus,
      connectivity: "offline",
      viewerReachability: "ok",
    },
  };
}
