import { useMemo, type ReactNode } from "react";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { HostRuntimeContext, useHostBinding } from "@/lib/host/runtime";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useViewingHostDropsWhenUnreachable } from "@/hooks/environment/team/use-viewing-host-drops-when-unreachable";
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
  useViewingHostDropsWhenUnreachable(viewingHostId, scope.hosts.refetch);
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
