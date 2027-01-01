import { useHostUnreached } from "@/hooks/host/use-host-unreached";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostNameFromLabel } from "@/lib/host/host-name";

export function useChangeComputer(hostId: string) {
  const entry = useHostDirectoryEntry(hostId);
  return {
    computer: hostNameFromLabel(entry?.label ?? null, hostId),
    unreached: useHostUnreached(entry),
  };
}
