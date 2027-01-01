import { useHostLease } from "@/hooks/host/use-host-lease";
import { leaseUnavailability } from "@/lib/host/lease-unavailability";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostNameFromLabel } from "@/lib/host/host-name";

export function useChangeComputer(hostId: string) {
  const entry = useHostDirectoryEntry(hostId);
  return {
    computer: hostNameFromLabel(entry?.label ?? null, hostId),
    unreached: leaseUnavailability(useHostLease(hostId), entry) === "unreached",
  };
}
