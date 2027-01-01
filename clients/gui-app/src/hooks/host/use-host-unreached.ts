import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { leaseUnavailability } from "@/lib/host/lease-unavailability";

export function useHostUnreached(hostId: string | null): boolean {
  const lease = useHostLease(hostId);
  const entry = useHostDirectoryEntry(
    lease?.dead?.reason === "offline" ? hostId : null,
  );
  return leaseUnavailability(lease, entry) === "unreached";
}
