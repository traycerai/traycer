import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import { useAnsweredSinceMount } from "@/components/settings/move/answered-this-opening";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { useHostQueryEntryHash } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";

// Cached status predates this opening. An in-flight read can still answer
// after mount, so refetch only if none is pending. Until an answer arrives,
// unread flags failure or missing support.
export function useStatusReadFromNow(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string,
): {
  readonly data: EnvironmentStatusResponseV13 | null;
  readonly unread: boolean;
} {
  const status = useEnvironmentStatusRead(client, hostId, true);
  const queryClient = useQueryClient();
  const hash = useHostQueryEntryHash<HostRpcRegistry, "environment.status">({
    client,
    method: "environment.status",
    params: {},
    cacheKeyIdentity: undefined,
  });
  useEffect(() => {
    if (queryClient.getQueryCache().get(hash)?.state.fetchStatus === "fetching")
      return;
    void queryClient.invalidateQueries({
      predicate: (query) => query.queryHash === hash,
    });
  }, [queryClient, hash]);
  const data = useAnsweredSinceMount(queryClient, hash, status.data);
  return {
    data,
    unread: data === null && (status.isError || status.supported === false),
  };
}
