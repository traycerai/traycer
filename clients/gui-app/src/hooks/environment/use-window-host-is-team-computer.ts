import { useCallback, useMemo, useSyncExternalStore } from "react";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isTeamComputer } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import { useHostClient } from "@/lib/host";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/**
 * `unknown` while the registry has not answered, pending or failed with no
 * earlier answer, and for a host whose row names no owner. The registry names
 * the owner of every host a person holds.
 */
export type WindowHostOwnership = "team" | "not-team" | "unknown";

/** A missing registry row does not prove ownership; web has no computer here. */
export function usePhysicalHostOwnership(): WindowHostOwnership {
  const hostId = useReactiveLocalHostId();
  const registered = useRegisteredHosts();
  const runnerHost = useRunnerHostOrNull();
  if (hostId === null)
    return runnerHost !== null && runnerHost.hostManagement === null
      ? "not-team"
      : "unknown";
  if (
    registered.isError ||
    registered.data === undefined ||
    registered.data === null
  )
    return "unknown";
  const host = registered.data.hosts.find((entry) => entry.hostId === hostId);
  if (host?.owner === undefined) return "unknown";
  return host.owner.kind === "team" ? "team" : "not-team";
}

/** Callers treat `unknown` as `team`. */
export function useWindowHostOwnership(): WindowHostOwnership {
  const client = useHostClient();
  const registered = useRegisteredHosts();
  const teamComputerIds = useMemo(
    () =>
      registered.data === undefined
        ? null
        : new Set(
            (registered.data?.hosts ?? [])
              .filter((host) => host.owner?.kind === "team")
              .map((host) => host.hostId),
          ),
    [registered.data],
  );
  const read = useCallback((): WindowHostOwnership => {
    const entry = client.getActiveHost();
    if (entry === null) return "not-team";
    if (isRemoteHostDirectoryEntry(entry)) {
      if (isTeamComputer(entry)) return "team";
      return entry.owner === null ? "unknown" : "not-team";
    }
    if (entry.kind !== "local") return "not-team";
    if (teamComputerIds === null) return "unknown";
    return teamComputerIds.has(entry.hostId) ? "team" : "not-team";
  }, [client, teamComputerIds]);
  return useSyncExternalStore(subscribeAnyHostRowChanged, read, read);
}
