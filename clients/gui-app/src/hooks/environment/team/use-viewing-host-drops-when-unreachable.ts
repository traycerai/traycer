import { useEffect } from "react";
import { matchQuery, useQueryClient } from "@tanstack/react-query";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import type { TeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";

/**
 * The inventory names who may be viewed, and it polls slowly. A read the
 * viewed computer could not answer asks for it again at once, so a computer
 * that has gone drops out instead of standing behind a Retry that cannot
 * succeed.
 */
export function useViewingHostDropsWhenUnreachable(
  viewingHostId: string | null,
  refetchHosts: TeamViewingHost["hosts"]["refetch"],
): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (viewingHostId === null) return;
    const scopeKey = hostQueryKeys.scope(viewingHostId);
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "error") return;
      if (!matchQuery({ queryKey: scopeKey }, event.query)) return;
      const error: unknown = event.action.error;
      if (!(error instanceof HostRpcError) || !isHostTransportFailure(error))
        return;
      void refetchHosts({ cancelRefetch: false });
    });
  }, [queryClient, viewingHostId, refetchHosts]);
}
