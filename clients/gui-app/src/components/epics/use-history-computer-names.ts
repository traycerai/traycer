import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useEnvironmentHostNames } from "@/hooks/environment/use-environment-host-names";
import { computerNameFromLabel } from "@/lib/host/host-name";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";

/**
 * What History calls each computer in `hostIds`. A task outlives the computer
 * it ran on, so some are gone from the directory: those keep the last name the
 * app can still read, or say they were removed. Never the bare host id.
 */
export function useHistoryComputerNames(
  directory: ReadonlyArray<HostDirectoryEntry> | undefined,
  hostIds: ReadonlyArray<string>,
): (hostId: string) => string {
  const labels = new Map(
    directory?.map((entry) => [entry.hostId, entry.label]),
  );
  const ended = useEndedSandboxHostsStore((state) => state.byHostId);
  const environmentName = useEnvironmentHostNames(
    directory !== undefined && hostIds.some((hostId) => !labels.has(hostId)),
  );
  return (hostId) => {
    const label = labels.get(hostId);
    if (directory === undefined || label !== undefined)
      return computerNameFromLabel(label ?? null, hostId);
    return (
      ended[hostId]?.name ??
      environmentName(hostId) ??
      `Removed computer …${hostId.slice(-6)}`
    );
  };
}
