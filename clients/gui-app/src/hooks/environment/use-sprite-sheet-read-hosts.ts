import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useTaskSessionHostId } from "@/hooks/epics/use-task-session-host-id";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  useReactiveHostsReadiness,
  type ReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import { useReactiveLocalHostEntry } from "@/hooks/host/use-reactive-local-host-entry";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { isLeaseServing } from "@/lib/host/owner-gone-write-routing";
import {
  SPRITE_SHEETS_READ_METHOD,
  spriteSheetHostsToAsk,
} from "@/lib/task-bots/sprite-sheet-images";

/**
 * Whether a call can be sent to a computer now. One with no lease published
 * is judged by its address alone.
 */
function reachable(
  readiness: ReactiveHostReadiness | undefined,
  lease: HostLeaseSnapshot | null,
): boolean {
  return (
    readiness?.canExecute === true && (lease === null || isLeaseServing(lease))
  );
}

/**
 * The computers sheet reads go to, in the order they are asked: the one
 * serving the task's open session, then the one serving the app, then this
 * device's own. A computer whose connection is down, or that does not answer
 * the read, is left out. This is a plain read of account data: it moves no
 * tile and no surface to another computer.
 */
export function useSpriteSheetReadHosts(
  taskId: string | null,
  environmentId: string | null,
): readonly HostClient<HostRpcRegistry>[] {
  const binding = useHostBinding();
  const ownId = useTaskSessionHostId(taskId ?? "");
  const servingId = useEffectiveHostId();
  const localId = useReactiveLocalHostEntry()?.hostId ?? null;
  const clients = useMemo(
    () =>
      [ownId, servingId, localId].map((hostId) =>
        hostId === null ? null : resolveNamedHostClient(binding, hostId),
      ),
    [binding, localId, ownId, servingId],
  );
  const readiness = useReactiveHostsReadiness(clients);
  const capability = { method: SPRITE_SHEETS_READ_METHOD, environmentId };
  const ownReachable = reachable(readiness.at(0), useHostLease(ownId));
  const servingReachable = reachable(readiness.at(1), useHostLease(servingId));
  const localReachable = reachable(readiness.at(2), useHostLease(localId));
  const ownSupported = useHostSupportsMethod(ownId, capability);
  const servingSupported = useHostSupportsMethod(servingId, capability);
  const localSupported = useHostSupportsMethod(localId, capability);
  return useMemo(
    () =>
      spriteSheetHostsToAsk([
        {
          hostId: ownId,
          client: clients.at(0) ?? null,
          reachable: ownReachable,
          supported: ownSupported,
        },
        {
          hostId: servingId,
          client: clients.at(1) ?? null,
          reachable: servingReachable,
          supported: servingSupported,
        },
        {
          hostId: localId,
          client: clients.at(2) ?? null,
          reachable: localReachable,
          supported: localSupported,
        },
      ]),
    [
      clients,
      localId,
      localReachable,
      localSupported,
      ownId,
      ownReachable,
      ownSupported,
      servingId,
      servingReachable,
      servingSupported,
    ],
  );
}
