import { useEffect, type ReactNode } from "react";
import { matchQuery, useQueryClient } from "@tanstack/react-query";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostRuntimeContext, useHostBinding } from "@/lib/host/runtime";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { TeamViewingHostReadContext } from "@/components/settings/host-scope/team-viewing-host-read-context";

/** Only a host running this team can supply live facts or room files. */
export function TeamViewingHostBinding(props: {
  readonly children: ReactNode;
  readonly unavailable: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const scope = useTeamViewingHost();
  const queryClient = useQueryClient();
  const viewingHostId = scope.viewingHost?.hostId ?? null;
  const refetchHosts = scope.hosts.refetch;
  // The inventory names who may be viewed, and it polls slowly. A read the
  // viewed computer could not answer asks for it again at once, so a computer
  // that has gone drops out instead of standing behind a Retry that cannot
  // succeed.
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
  if (binding === null || scope.client === null || scope.viewingHost === null)
    return props.unavailable;
  return (
    <HostRuntimeContext.Provider
      value={{
        ...binding,
        hostId: scope.viewingHost.hostId,
        hostClient: scope.client,
      }}
    >
      <TeamViewingHostReadContext.Provider value>
        {props.children}
      </TeamViewingHostReadContext.Provider>
    </HostRuntimeContext.Provider>
  );
}
