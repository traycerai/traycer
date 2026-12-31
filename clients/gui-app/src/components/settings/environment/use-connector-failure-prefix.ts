import { useRequesterHost } from "@/hooks/host/use-requester-host-id";
import { useHostClient } from "@/lib/host";
import { computerNameFromLabel } from "@/lib/host/host-name";

/** A connector can be checked on a different computer even in Personal. */
export function useConnectorFailurePrefix(): string {
  const host = useRequesterHost(useHostClient());
  return host?.kind === "remote"
    ? `On ${computerNameFromLabel(host.label, host.hostId)} · `
    : "";
}
