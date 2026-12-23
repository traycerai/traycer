import { quotedHostReference } from "@/lib/host/host-name";

/**
 * What a diff whose snapshot is on the chat's computer says. `hostLabel` is
 * the computer known to be unreachable; `null` is a tile bound to Traycer
 * cloud, which stays on the cloud for life and knows nothing of the
 * computer's reach, so it says only where the change is.
 */
export function snapshotOnComputerCopy(hostLabel: string | null): string {
  if (hostLabel === null) return "This change is on the host.";
  return `This change is on ${quotedHostReference(hostLabel, false)}, which is currently unreachable. The diff will load once that host is back.`;
}
