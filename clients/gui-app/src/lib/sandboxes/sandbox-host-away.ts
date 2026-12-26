import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote";
import type { SurfacePinFleetView } from "@traycer-clients/shared/host-selection/surface-pin-deposed";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import {
  useEndedSandboxesStore,
  useListedSandboxStatesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";

/**
 * Whether `hostId` is a sandbox that is asleep or gone, or on its way there,
 * and no session with it is up. Its lease alone can read `connecting` for as
 * long as it sleeps, and after its end.
 */
export function isSandboxAway(
  hostId: string,
  fleet: SurfacePinFleetView,
): boolean {
  if (isSandboxEnded(hostId)) return true;
  const state = useListedSandboxStatesStore.getState().byHostId?.[hostId];
  if (state === undefined || !awayState(state)) return false;
  if (isSandboxConnected(hostId)) return false;
  const lease = fleet.leases.find((candidate) => candidate.hostId === hostId);
  return lease?.status !== "ready" && lease?.status !== "degraded";
}

/**
 * Whether `hostId` is a listed sandbox with a session up. It can be back
 * before the list or its lease says so.
 */
export function isSandboxConnected(hostId: string): boolean {
  return (
    !isSandboxEnded(hostId) &&
    useListedSandboxStatesStore.getState().byHostId?.[hostId] !== undefined &&
    hasReadyRemoteSession(hostId)
  );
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

/** Whether a task's hosts say `hostId` was a sandbox that is destroyed. */
export function isSandboxEnded(hostId: string): boolean {
  return useEndedSandboxesStore.getState().hostIds.has(hostId);
}
