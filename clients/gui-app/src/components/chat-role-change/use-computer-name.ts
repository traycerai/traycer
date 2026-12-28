import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostNameFromLabel } from "@/lib/host/host-name";

export function useComputerName(hostId: string): string {
  const entry = useHostDirectoryEntry(hostId);
  return hostNameFromLabel(entry?.label ?? null, hostId);
}
