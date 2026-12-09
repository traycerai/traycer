import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostQuery } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";

const EMPTY_PARAMS = {};

/**
 * Whether the app reads and writes this host's records
 * (`host.status@1.12` `recordsHub`). Shares the Overview's `host.status` query.
 * `null` until the host first answers: a caller picks neither store until it
 * knows, and keeps the last answer after. `false` for a host older than 1.12.
 */
export function useHostRecordsHub(hostId: string | null): boolean | null {
  const client = useHostClientForHostId(hostId);
  const query = useHostQuery<HostRpcRegistry, "host.status">({
    cacheKeyIdentity: undefined,
    client,
    method: "host.status",
    params: EMPTY_PARAMS,
    options: { enabled: client !== null, staleTime: 30_000, poll: true },
  });
  return query.data?.recordsHub ?? null;
}
