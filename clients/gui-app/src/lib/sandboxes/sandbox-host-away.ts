import type { QueryClient } from "@tanstack/react-query";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { SurfacePinFleetView } from "@traycer-clients/shared/host-selection/surface-pin-deposed";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useListedSandboxStatesStore } from "@/stores/sandboxes/listed-sandbox-states-store";

/**
 * Whether the sandbox list says `hostId` is asleep or gone, or on its way
 * there, and no session with it is up. Its lease alone can read `connecting`
 * for as long as it sleeps.
 */
export function isListedSandboxAway(
  hostId: string,
  fleet: SurfacePinFleetView,
): boolean {
  const state = useListedSandboxStatesStore.getState().byHostId?.[hostId];
  if (state === undefined || !awayState(state)) return false;
  const lease = fleet.leases.find((candidate) => candidate.hostId === hostId);
  return lease?.status !== "ready" && lease?.status !== "degraded";
}

function awayState(state: HostSandboxState): boolean {
  switch (state) {
    case "suspending":
    case "suspended":
    case "stopping":
    case "stopped":
    case "destroying":
    case "destroyed":
    case "failed":
    case "released":
      return true;
    case "creating":
    case "resuming":
    case "starting":
    case "awake":
      return false;
  }
}

/**
 * Whether the task's own hosts, as last read, say `hostId` was a sandbox that
 * is destroyed. The end is permanent, so an old answer still holds.
 */
export function isTaskSandboxEnded(
  queryClient: QueryClient,
  epicId: string,
  hostId: string,
): boolean {
  return queryClient
    .getQueriesData<ResponseOfMethod<HostRpcRegistry, "epic.listTaskHosts">>({
      predicate: (query) =>
        hostQueryKeys.matchesMethodOnAnyHost(
          query.queryKey,
          "epic.listTaskHosts",
        ) &&
        query.queryKey.some(
          (part) =>
            typeof part === "object" &&
            part !== null &&
            "taskId" in part &&
            part.taskId === epicId,
        ),
    })
    .some(([, data]) =>
      data?.hosts.some(
        (host) => host.hostId === hostId && host.sandboxEnd !== null,
      ),
    );
}
