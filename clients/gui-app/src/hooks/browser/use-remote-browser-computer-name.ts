import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";

/**
 * The display name of `hostId` when it refers to a computer other than this
 * machine, or `null` for local tabs and computers whose name has not resolved.
 */
export function useRemoteBrowserComputerName(hostId: string): string | null {
  const localHostId = useReactiveLocalHostId();
  const entry = useHostDirectoryEntry(hostId);
  if (hostId === localHostId) return null;
  const label = hostNameFromLabel(entry?.label ?? null, hostId);
  return label === UNNAMED_HOST_LABEL ? null : label;
}
