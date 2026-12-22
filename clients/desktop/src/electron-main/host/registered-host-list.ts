import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { config } from "../../config";

// Only admitted rows can reach routing. Settings also needs a description of
// refusals, whether the listing joined sign-in discovery or fetched directly.
export function registeredHostList({
  hosts,
  offered,
  changedStaticKeys,
  userId,
}: {
  hosts: HostListItem[];
  offered: readonly HostListItem[];
  changedStaticKeys: ReadonlySet<string> | undefined;
  userId: string | undefined;
}): RegisteredHostList {
  const allowed = new Set(hosts.map((host) => host.hostId));
  const blockedHosts = offered
    .filter((host) => !allowed.has(host.hostId))
    .map((host) => ({
      hostId: host.hostId,
      displayName: host.displayName,
      staging: config.environment === "staging",
      canVerify:
        changedStaticKeys?.has(host.hostId) === true &&
        host.kind !== "sandbox" &&
        host.owner?.kind === "user" &&
        host.owner.id === userId,
    }));
  return { hosts, ...(blockedHosts.length === 0 ? {} : { blockedHosts }) };
}
