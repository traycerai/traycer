import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useEnvironmentHostNames } from "@/hooks/environment/use-environment-host-names";
import { useKnownHostIds } from "@/hooks/host/use-known-host-ids";
import { computerNameFromLabel } from "@/lib/host/host-name";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";

export interface HistoryComputer {
  /** Never the bare host id. */
  readonly name: string;
  /** The account no longer has it. False while its computers are unread. */
  readonly removed: boolean;
}

/**
 * What History calls each computer in `hostIds`, and whether it is gone. A
 * task outlives the computer it ran on, so one the directory lacks keeps the
 * last name the app can still read. It is called removed only once the
 * account's computers have been read: until then the directory may hold this
 * machine alone.
 */
export function useHistoryComputers(
  directory: ReadonlyArray<HostDirectoryEntry> | undefined,
  hostIds: ReadonlyArray<string>,
): (hostId: string) => HistoryComputer {
  const labels = new Map(
    directory?.map((entry) => [entry.hostId, entry.label]),
  );
  const knownHostIds = useKnownHostIds();
  const known = knownHostIds === null ? null : new Set(knownHostIds);
  const ended = useEndedSandboxHostsStore((state) => state.byHostId);
  const environmentName = useEnvironmentHostNames(
    directory !== undefined && hostIds.some((hostId) => !labels.has(hostId)),
  );
  return (hostId) => {
    const label = labels.get(hostId);
    if (label !== undefined)
      return { name: computerNameFromLabel(label, hostId), removed: false };
    const removed = known?.has(hostId) === false;
    const unnamed = removed
      ? `Removed …${hostId.slice(-6)}`
      : computerNameFromLabel(null, hostId);
    return {
      name: ended[hostId]?.name ?? environmentName(hostId) ?? unnamed,
      removed,
    };
  };
}
