import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useRequesterHost } from "@/hooks/host/use-requester-host-id";
import { useHostClient } from "@/lib/host";
import { computerNameFromLabel } from "@/lib/host/host-name";

/** Empty for this computer's own answer. */
export function connectorFailurePrefix(
  host: HostDirectoryEntry | null,
): string {
  return host?.kind === "remote"
    ? `On ${computerNameFromLabel(host.label, host.hostId)} · `
    : "";
}

/** A connector can be checked on a different computer even in Personal. */
export function useConnectorFailurePrefix(): string {
  return connectorFailurePrefix(useRequesterHost(useHostClient()));
}
