import { useEffect, useMemo, type ReactNode } from "react";
import { matchQuery, useQueryClient } from "@tanstack/react-query";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { HostRuntimeContext, useHostBinding } from "@/lib/host/runtime";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { TeamViewingHostReadContext } from "@/components/settings/host-scope/team-viewing-host-read-context";

/** Only a host running this team can supply live facts or room files. */
export function TeamViewingHostBinding(props: {
  readonly children: ReactNode;
  readonly unavailable: ReactNode;
  /**
   * Optional computer id override when a caller (such as Environment Providers)
   * falls back to an online computer while `scope.viewingHost` points at a
   * sandbox or unborrowed host.
   */
  readonly hostId?: string | null;
}): ReactNode {
  const binding = useHostBinding();
  const scope = useTeamViewingHost();
  const queryClient = useQueryClient();
  const overrideHostId =
    props.hostId !== undefined &&
    props.hostId !== null &&
    props.hostId !== scope.viewingHost?.hostId
      ? props.hostId
      : null;
  const overrideClient = useMemo(
    () =>
      overrideHostId === null
        ? null
        : resolveNamedHostClient(binding, overrideHostId),
    [binding, overrideHostId],
  );
  const viewingHostId = overrideHostId ?? scope.viewingHost?.hostId ?? null;
  const client = overrideHostId !== null ? overrideClient : scope.client;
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
  if (binding === null || client === null || viewingHostId === null)
    return props.unavailable;
  return (
    <HostRuntimeContext.Provider
      value={{
        ...binding,
        hostId: viewingHostId,
        hostClient: client,
      }}
    >
      <TeamViewingHostReadContext.Provider value>
        {props.children}
      </TeamViewingHostReadContext.Provider>
    </HostRuntimeContext.Provider>
  );
}
