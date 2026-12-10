import type { UseQueryResult } from "@tanstack/react-query";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostQuery } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";

const EMPTY_PARAMS = {};

/**
 * The `host.status` query behind {@link useHostRecordsHub}, for a surface that
 * has to show why the answer is missing. Shares the Overview's query.
 */
export function useHostRecordsHubQuery(
  hostId: string | null,
): UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "host.status">,
  HostRpcError
> {
  const client = useHostClientForHostId(hostId);
  return useHostQuery<HostRpcRegistry, "host.status">({
    cacheKeyIdentity: undefined,
    client,
    method: "host.status",
    params: EMPTY_PARAMS,
    options: { enabled: client !== null, staleTime: 30_000, poll: true },
  });
}

/**
 * Whether the app reads and writes this host's records
 * (`host.status@1.12` `recordsHub`). `null` until the host first answers: a
 * caller picks neither store until it knows, and keeps the last answer after.
 * `false` for a host older than 1.12.
 */
export function useHostRecordsHub(hostId: string | null): boolean | null {
  return useHostRecordsHubQuery(hostId).data?.recordsHub ?? null;
}
